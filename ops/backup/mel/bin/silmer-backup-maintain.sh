#!/usr/bin/env bash
# INT-3 / T07.3 — retenção, prune e check do repositório restic no mel.
# Roda como root, direto no disco (o rest-server é append-only para a VPS).
# Retenção (EASYPANEL-TOPOLOGY §10): 48 horárias e 35 diárias.
set -euo pipefail
umask 077

readonly REPO="${SILMER_BACKUP_REPO:-/srv/silmer-backup/rest/silmer-vps}"
readonly PASSWORD_FILE="${SILMER_BACKUP_PASSWORD_FILE:-/etc/silmer-backup/restic.pass}"
readonly STATE_DIR="${SILMER_BACKUP_STATE_DIR:-/var/lib/silmer-backup}"
readonly CACHE_DIR="${SILMER_BACKUP_CACHE_DIR:-/var/cache/silmer-backup/restic}"
readonly SNAPSHOT_HOST="silmer-vps"

mkdir -p "$STATE_DIR" "$CACHE_DIR"

write_state() {
  local result="$1" code="$2"
  printf '{"unit":"maintain","result":"%s","code":"%s","finishedAt":"%s"}\n' \
    "$result" "$code" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$STATE_DIR/maintain.json.tmp"
  mv "$STATE_DIR/maintain.json.tmp" "$STATE_DIR/maintain.json"
}

if [[ ! -f "$PASSWORD_FILE" ]]; then
  write_state failed PASSWORD_FILE_MISSING
  echo "MAINTAIN_FAILED code=PASSWORD_FILE_MISSING" >&2
  exit 2
fi
if [[ ! -f "$REPO/config" ]]; then
  write_state failed REPOSITORY_MISSING
  echo "MAINTAIN_FAILED code=REPOSITORY_MISSING" >&2
  exit 2
fi

# O mesmo lock serializa maintain e check; o frescor usa --no-lock.
exec 9>"$STATE_DIR/repo.lock"
if ! flock --wait 7200 9; then
  write_state failed LOCAL_LOCK_TIMEOUT
  echo "MAINTAIN_FAILED code=LOCAL_LOCK_TIMEOUT" >&2
  exit 3
fi

restic_args=(--repo "$REPO" --password-file "$PASSWORD_FILE" --cache-dir "$CACHE_DIR" --quiet)

# --retry-lock: a VPS pode estar no meio de um `restic copy` (lock não exclusivo).
if ! restic "${restic_args[@]}" --retry-lock 30m forget \
  --host "$SNAPSHOT_HOST" \
  --keep-hourly 48 \
  --keep-daily 35 \
  --prune >/dev/null; then
  write_state failed FORGET_PRUNE_FAILED
  echo "MAINTAIN_FAILED code=FORGET_PRUNE_FAILED" >&2
  exit 4
fi

if ! restic "${restic_args[@]}" --retry-lock 30m check >/dev/null; then
  write_state failed CHECK_FAILED
  echo "MAINTAIN_FAILED code=CHECK_FAILED" >&2
  exit 5
fi

write_state ok NONE
echo "MAINTAIN_OK"
