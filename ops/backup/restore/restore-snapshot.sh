#!/usr/bin/env bash
# INT-3 / T07.3 — restaura um snapshot restic do backup off-host e o confere.
#
# Variáveis:
#   RESTIC_REPOSITORY     ex.: rest:http://<user>:<senha>@100.68.136.88:8000/<user>/
#                         (fica só no ambiente; nunca na linha de comando)
#   RESTIC_PASSWORD_FILE  senha do repositório (escrow, 0600)
#   RESTORE_TARGET        diretório novo ou vazio que recebe o restore
#   SNAPSHOT              `latest` (padrão) ou id do snapshot do host silmer-vps
#   DISASTER_DECLARED_AT  ISO-8601 UTC do desastre declarado (padrão: agora)
#   NODE_BIN              node >= 22 (padrão: node)
#
# Resultado em RESTORE_TARGET:
#   snapshot/state/work/current/...   manifesto, dumps, volumes, hash files
#   snapshot/state/mirror/<bucket>/   espelho dos objetos
#   ledger-newest/.../deletions.ndjson ledger do snapshot MAIS NOVO, sempre
#   restore-info.env                  ids do snapshot restaurado e do mais novo
#   verify-result.json, timings.json  só contagens e horários
#   logs/                             stderr das ferramentas (0700, no host)
set -euo pipefail
umask 077

KIT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
readonly KIT_DIR
NODE_BIN="${NODE_BIN:-node}"
readonly SNAPSHOT_HOST="silmer-vps"
SNAPSHOT="${SNAPSHOT:-latest}"
# shellcheck source=lib.sh
. "$KIT_DIR/lib.sh"

[[ -n "${RESTIC_REPOSITORY:-}" ]] || fail "RESTIC_REPOSITORY_MISSING"
[[ -r "${RESTIC_PASSWORD_FILE:-}" ]] || fail "RESTIC_PASSWORD_FILE_MISSING"
[[ -n "${RESTORE_TARGET:-}" ]] || fail "RESTORE_TARGET_MISSING"
for dependency in restic "$NODE_BIN"; do
  command -v "$dependency" >/dev/null 2>&1 || fail "MISSING_DEPENDENCY:$dependency"
done
if [[ -e "$RESTORE_TARGET" && -n "$(ls -A "$RESTORE_TARGET")" ]]; then
  fail "RESTORE_TARGET_NOT_EMPTY"
fi
mkdir -p "$RESTORE_TARGET/logs" "$RESTORE_TARGET/work"
chmod 0700 "$RESTORE_TARGET" "$RESTORE_TARGET/logs" "$RESTORE_TARGET/work"
RESTORE_TARGET="$(cd "$RESTORE_TARGET" && pwd)"
readonly RESTORE_TARGET
export TIMINGS="$RESTORE_TARGET/timings.json"
export RESTIC_PASSWORD_FILE
export RESTIC_CACHE_DIR="$RESTORE_TARGET/work/restic-cache"
readonly LOGS="$RESTORE_TARGET/logs"
readonly WORK_DIR="$RESTORE_TARGET/snapshot/state/work/current"
readonly MIRROR_DIR="$RESTORE_TARGET/snapshot/state/mirror"
readonly LEDGER_PATH="/state/work/current/ledger/deletions.ndjson"

kit timing "$TIMINGS" mark disasterDeclaredAt "${DISASTER_DECLARED_AT:-now}"
kit timing "$TIMINGS" mark restoreStartedAt now

resolve_snapshots() {
  restic snapshots --host "$SNAPSHOT_HOST" --json \
    >"$RESTORE_TARGET/work/snapshots.json" 2>>"$LOGS/restic.log"
  local selected newest
  selected="$(kit pick-snapshot "$SNAPSHOT" <"$RESTORE_TARGET/work/snapshots.json")"
  newest="$(kit pick-snapshot latest <"$RESTORE_TARGET/work/snapshots.json")"
  printf 'SNAPSHOT_ID=%s\nNEWEST_SNAPSHOT_ID=%s\n' "$selected" "$newest" \
    >"$RESTORE_TARGET/restore-info.env"
}

restore_selected() {
  # shellcheck source=/dev/null
  . "$RESTORE_TARGET/restore-info.env"
  restic restore "$SNAPSHOT_ID" --target "$RESTORE_TARGET/snapshot" \
    >>"$LOGS/restic.log" 2>&1
  [[ -f "$WORK_DIR/manifest.json" ]]
}

restore_newest_ledger() {
  # shellcheck source=/dev/null
  . "$RESTORE_TARGET/restore-info.env"
  # O ledger vem SEMPRE do snapshot mais novo, qualquer que seja o restaurado.
  restic restore "$NEWEST_SNAPSHOT_ID" --target "$RESTORE_TARGET/ledger-newest" \
    --include "$LEDGER_PATH" >>"$LOGS/restic.log" 2>&1
  [[ -f "$RESTORE_TARGET/ledger-newest$LEDGER_PATH" ]]
}

verify_restore() {
  "$NODE_BIN" "$KIT_DIR/verify-restore.mjs" --work "$WORK_DIR" \
    --mirror "$MIRROR_DIR" --out "$RESTORE_TARGET/verify-result.json" >/dev/null
}

step resolve-snapshots resolve_snapshots
step restic-restore restore_selected
step restore-newest-ledger restore_newest_ledger
step verify-restore verify_restore

# shellcheck source=/dev/null
. "$RESTORE_TARGET/restore-info.env"
same="no"
if [[ "$SNAPSHOT_ID" == "$NEWEST_SNAPSHOT_ID" ]]; then same="yes"; fi
printf 'RESTORE_SNAPSHOT_OK target=%s snapshot=%s newest=%s same=%s\n' \
  "$RESTORE_TARGET" "${SNAPSHOT_ID:0:8}" "${NEWEST_SNAPSHOT_ID:0:8}" "$same"
