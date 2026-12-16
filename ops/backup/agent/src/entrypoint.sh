#!/bin/sh
# Off-host backup agent entrypoint (INT-3 / T07.3). Runs under tini.
#
# 1. Starts tailscaled in userspace mode (no root, no TUN) with an outbound
#    HTTP proxy on 127.0.0.1:1055 that only `restic copy` uses.
# 2. Logs in with TS_AUTHKEY only when the persisted state is not logged in.
# 3. Runs one cycle per hour at minute BACKUP_MINUTE (UTC).
#
# BACKUP_RUN_ONCE=1      run one cycle now and exit with its code.
# BACKUP_SKIP_TAILSCALE=1 do not start tailscale (local tests only).
#
# Never `set -x` here: the environment carries credentials.
set -eu

APP_DIR="${BACKUP_APP_DIR:-/app}"
STATE_DIR="${BACKUP_STATE_DIR:-/state}"

# EasyPanel volumes are host binds created root-owned. Started as root, fix
# the state dir ownership once and drop to the unprivileged `node` user.
if [ "$(id -u)" = "0" ]; then
  mkdir -p "$STATE_DIR"
  chown -R node:node "$STATE_DIR"
  chmod 0700 "$STATE_DIR"
  exec setpriv --reuid=node --regid=node --init-groups "$0" "$@"
fi
TS_SOCKET="${BACKUP_TAILSCALE_SOCKET:-/tmp/tailscaled.sock}"
TSD_PID=""

log() {
  printf '{"at":"%s","event":"%s"}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1"
}

stop() {
  if [ -n "$TSD_PID" ]; then
    kill "$TSD_PID" 2>/dev/null || true
  fi
  exit 143
}
trap stop TERM INT

start_tailscaled() {
  mkdir -p "$STATE_DIR/tailscale"
  tailscaled \
    --tun=userspace-networking \
    --state="$STATE_DIR/tailscale/tailscaled.state" \
    --socket="$TS_SOCKET" \
    --outbound-http-proxy-listen=127.0.0.1:1055 \
    >/dev/null 2>&1 &
  TSD_PID=$!
  i=0
  while [ ! -S "$TS_SOCKET" ]; do
    i=$((i + 1))
    if [ "$i" -gt 60 ] || ! kill -0 "$TSD_PID" 2>/dev/null; then
      log tailscaled.start_failed
      return 1
    fi
    sleep 1
  done
  log tailscaled.started
}

tailscale_logged_in() {
  tailscale --socket="$TS_SOCKET" status --peers=false >/dev/null 2>&1
}

tailscale_login() {
  if tailscale_logged_in; then
    log tailscale.already_logged_in
    return 0
  fi
  if [ -z "${TS_AUTHKEY:-}" ]; then
    log tailscale.authkey_missing
    return 1
  fi
  if tailscale --socket="$TS_SOCKET" up \
    --authkey="$TS_AUTHKEY" \
    --hostname=silmer-vps-backup \
    --advertise-tags=tag:silmer-backup \
    --accept-dns=false \
    >/dev/null 2>&1; then
    log tailscale.logged_in
  else
    log tailscale.login_failed
    return 1
  fi
}

ensure_tailscale() {
  if [ "${BACKUP_SKIP_TAILSCALE:-0}" = "1" ]; then
    return 0
  fi
  if [ -z "$TSD_PID" ] || ! kill -0 "$TSD_PID" 2>/dev/null; then
    start_tailscaled || return 1
  fi
  # A failed login is not fatal: the cycle still writes the local snapshot,
  # and the copy step reports REMOTE_UNREACHABLE.
  tailscale_login || true
}

run_cycle() {
  status=0
  node "$APP_DIR/run-cycle.mjs" || status=$?
  return "$status"
}

ensure_tailscale || log tailscale.unavailable

if [ "${BACKUP_RUN_ONCE:-0}" = "1" ]; then
  status=0
  run_cycle || status=$?
  if [ -n "$TSD_PID" ]; then
    kill "$TSD_PID" 2>/dev/null || true
  fi
  exit "$status"
fi

while :; do
  seconds=$(node "$APP_DIR/next-run.mjs") || {
    log scheduler.invalid_backup_minute
    exit 1
  }
  sleep "$seconds" &
  wait $! || true
  ensure_tailscale || log tailscale.unavailable
  status=0
  run_cycle || status=$?
  # 2 = local snapshot saved, but a bucket, the copy or a cleanup failed.
  if [ "$status" = "75" ]; then
    : # run-cycle already logged contention; do not count it as failure
  elif [ "$status" = "2" ]; then
    log cycle.partial
  elif [ "$status" != "0" ]; then
    log cycle.failed
  fi
done
