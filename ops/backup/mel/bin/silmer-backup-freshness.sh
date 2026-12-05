#!/usr/bin/env bash
# INT-3 / T07.3 — alarme de frescor no mel (funciona com a VPS fora).
# Alerta (ntfy, throttle de 1 h por código) quando:
#   SNAPSHOT_STALE   último snapshot de silmer-vps com mais de 75 min;
#   SNAPSHOT_NONE    nenhum snapshot de silmer-vps;
#   REPO_UNREADABLE  restic não conseguiu listar o repositório;
#   REST_SERVER_DOWN rest-server não responde em 100.68.136.88:8000;
#   MAINTAIN_FAILED / CHECK_FAILED  última execução da unit falhou.
# Escreve /var/lib/silmer-backup/freshness.json só com idades, contagens e
# códigos. Sai 0 depois de alertar; sai != 0 só se não puder avaliar.
set -euo pipefail
umask 077

readonly REPO="${SILMER_BACKUP_REPO:-/srv/silmer-backup/rest/silmer-vps}"
readonly PASSWORD_FILE="${SILMER_BACKUP_PASSWORD_FILE:-/etc/silmer-backup/restic.pass}"
readonly STATE_DIR="${SILMER_BACKUP_STATE_DIR:-/var/lib/silmer-backup}"
readonly CACHE_DIR="${SILMER_BACKUP_CACHE_DIR:-/var/cache/silmer-backup/restic}"
readonly REST_URL="${SILMER_BACKUP_REST_URL:-http://100.68.136.88:8000/}"
readonly MAX_AGE_MINUTES="${SILMER_BACKUP_MAX_AGE_MINUTES:-75}"
readonly NOTIFY="${SILMER_BACKUP_NOTIFY:-/usr/local/bin/silmer-backup-notify.sh}"
readonly SNAPSHOT_HOST="silmer-vps"

for dependency in restic jq curl systemctl; do
  if ! command -v "$dependency" >/dev/null 2>&1; then
    echo "FRESHNESS_FAILED code=MISSING_DEPENDENCY:$dependency" >&2
    exit 2
  fi
done
mkdir -p "$STATE_DIR" "$CACHE_DIR"

now="$(date -u +%s)"
alerts=()
age_minutes="null"
snapshot_count="null"

# 1. Snapshots (sem lock: não compete com maintain/check nem com a VPS).
if snapshots_json="$(restic --repo "$REPO" --password-file "$PASSWORD_FILE" \
  --cache-dir "$CACHE_DIR" --no-lock --quiet \
  snapshots --host "$SNAPSHOT_HOST" --json 2>/dev/null)"; then
  snapshot_count="$(jq 'length' <<<"$snapshots_json")"
  if [[ "$snapshot_count" == "0" ]]; then
    alerts+=("SNAPSHOT_NONE")
  else
    newest="$(jq -r 'map(.time) | sort | last' <<<"$snapshots_json")"
    if newest_epoch="$(date -u -d "$newest" +%s 2>/dev/null)"; then
      age_minutes="$(((now - newest_epoch) / 60))"
      if ((age_minutes > MAX_AGE_MINUTES)); then
        alerts+=("SNAPSHOT_STALE")
      fi
    else
      alerts+=("REPO_UNREADABLE")
    fi
  fi
else
  alerts+=("REPO_UNREADABLE")
fi

# 2. rest-server: qualquer resposta HTTP (inclusive 401) prova que está de pé.
http_code="$(curl --silent --output /dev/null --max-time 10 \
  --write-out '%{http_code}' "$REST_URL" 2>/dev/null || true)"
rest_state="up"
if [[ -z "$http_code" || "$http_code" == "000" ]]; then
  rest_state="down"
  alerts+=("REST_SERVER_DOWN")
fi

# 3. Última execução de maintain/check.
unit_state() {
  if systemctl is-failed --quiet "$1"; then
    echo failed
  else
    echo ok
  fi
}
maintain_state="$(unit_state silmer-backup-maintain.service)"
check_state="$(unit_state silmer-backup-check.service)"
if [[ "$maintain_state" == "failed" ]]; then alerts+=("MAINTAIN_FAILED"); fi
if [[ "$check_state" == "failed" ]]; then alerts+=("CHECK_FAILED"); fi

last_check_result="unknown"
last_check_at="null"
if [[ -r "$STATE_DIR/check.json" ]]; then
  last_check_result="$(jq -r '.result // "unknown"' "$STATE_DIR/check.json" 2>/dev/null || echo unknown)"
  last_check_at="$(jq '.finishedAt // null' "$STATE_DIR/check.json" 2>/dev/null || echo null)"
fi

alerts_json="$(printf '%s\n' "${alerts[@]:-}" | jq -R . | jq -s 'map(select(length > 0))')"
jq -n \
  --arg checkedAt "$(date -u -d "@$now" +%Y-%m-%dT%H:%M:%SZ)" \
  --argjson ageMinutes "$age_minutes" \
  --argjson maxAgeMinutes "$MAX_AGE_MINUTES" \
  --argjson snapshotCount "$snapshot_count" \
  --arg restServer "$rest_state" \
  --arg lastMaintain "$maintain_state" \
  --arg lastCheckUnit "$check_state" \
  --arg lastCheckResult "$last_check_result" \
  --argjson lastCheckAt "$last_check_at" \
  --argjson alerts "$alerts_json" \
  '{schemaVersion: 1, checkedAt: $checkedAt, newestSnapshotAgeMinutes: $ageMinutes,
    maxAgeMinutes: $maxAgeMinutes, snapshotCount: $snapshotCount,
    restServer: $restServer, lastMaintain: $lastMaintain,
    lastCheckUnit: $lastCheckUnit, lastCheckResult: $lastCheckResult,
    lastCheckAt: $lastCheckAt, alerts: $alerts}' >"$STATE_DIR/freshness.json.tmp"
mv "$STATE_DIR/freshness.json.tmp" "$STATE_DIR/freshness.json"

for code in "${alerts[@]:-}"; do
  if [[ -z "$code" ]]; then continue; fi
  "$NOTIFY" "$code" "age_minutes=$age_minutes snapshots=$snapshot_count rest=$rest_state" || true
done

echo "FRESHNESS_DONE alerts=${#alerts[@]} age_minutes=$age_minutes snapshots=$snapshot_count rest=$rest_state"
