#!/usr/bin/env bash
# INT-3 / T07.3 — leitura dos dados do repositório restic no mel.
# Padrão (timer semanal): lê 1/7 dos pack files, girando o subconjunto pela
# semana ISO para cobrir o repositório inteiro a cada sete semanas.
# --full: lê todos os dados (manual, antes do drill trimestral).
set -euo pipefail
umask 077

readonly REPO="${SILMER_BACKUP_REPO:-/srv/silmer-backup/rest/silmer-vps}"
readonly PASSWORD_FILE="${SILMER_BACKUP_PASSWORD_FILE:-/etc/silmer-backup/restic.pass}"
readonly STATE_DIR="${SILMER_BACKUP_STATE_DIR:-/var/lib/silmer-backup}"
readonly CACHE_DIR="${SILMER_BACKUP_CACHE_DIR:-/var/cache/silmer-backup/restic}"

mode="subset"
case "${1:-}" in
  '') ;;
  --full) mode="full" ;;
  *)
    echo "usage: silmer-backup-check.sh [--full]" >&2
    exit 2
    ;;
esac

mkdir -p "$STATE_DIR" "$CACHE_DIR"

subset=""
if [[ "$mode" == "subset" ]]; then
  week="$(date -u +%V)"
  subset="$((10#$week % 7 + 1))/7"
fi

write_state() {
  local result="$1" code="$2"
  printf '{"unit":"check","mode":"%s","subset":"%s","result":"%s","code":"%s","finishedAt":"%s"}\n' \
    "$mode" "$subset" "$result" "$code" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$STATE_DIR/check.json.tmp"
  mv "$STATE_DIR/check.json.tmp" "$STATE_DIR/check.json"
}

if [[ ! -f "$PASSWORD_FILE" || ! -f "$REPO/config" ]]; then
  write_state failed REPOSITORY_OR_PASSWORD_MISSING
  echo "CHECK_FAILED code=REPOSITORY_OR_PASSWORD_MISSING" >&2
  exit 2
fi

exec 9>"$STATE_DIR/repo.lock"
if ! flock --wait 7200 9; then
  write_state failed LOCAL_LOCK_TIMEOUT
  echo "CHECK_FAILED code=LOCAL_LOCK_TIMEOUT" >&2
  exit 3
fi

read_flag=(--read-data)
if [[ "$mode" == "subset" ]]; then
  read_flag=("--read-data-subset=$subset")
fi

if restic --repo "$REPO" --password-file "$PASSWORD_FILE" --cache-dir "$CACHE_DIR" \
  --quiet --retry-lock 30m check "${read_flag[@]}" >/dev/null; then
  write_state ok NONE
  echo "CHECK_OK mode=$mode subset=${subset:-all}"
else
  write_state failed READ_DATA_FAILED
  echo "CHECK_FAILED code=READ_DATA_FAILED mode=$mode" >&2
  exit 4
fi
