#!/usr/bin/env bash
# INT-3 / T07.3 — envia um alerta ntfy sem PII, com throttle por código.
# Uso: silmer-backup-notify.sh CODE [linha-de-detalhe]
#   CODE: [A-Za-z0-9_:.@-]+ (ex.: SNAPSHOT_STALE, UNIT_FAILED:silmer-backup-check)
#   detalhe: apenas códigos, idades e contagens (nunca dados ou URLs).
# No máximo um alerta por código por hora (estado em /var/lib/silmer-backup).
set -euo pipefail
umask 077

readonly ENV_FILE="${SILMER_BACKUP_ENV_FILE:-/etc/silmer-backup/env}"
readonly STATE_DIR="${SILMER_BACKUP_STATE_DIR:-/var/lib/silmer-backup}"
readonly THROTTLE_SECONDS="${SILMER_BACKUP_ALERT_THROTTLE_SECONDS:-3600}"

code="${1:-}"
detail="${2:-}"

readonly code_pattern='^[A-Za-z0-9_:.@-]{1,96}$'
readonly detail_pattern='^[A-Za-z0-9_:.,=/ -]*$'
if [[ ! "$code" =~ $code_pattern ]]; then
  echo "NOTIFY_INVALID_CODE" >&2
  exit 2
fi
if ((${#detail} > 400)) || [[ ! "$detail" =~ $detail_pattern ]]; then
  detail="detail-redacted"
fi

mkdir -p "$STATE_DIR/alerts"
stamp_file="$STATE_DIR/alerts/$(printf '%s' "$code" | tr -c 'A-Za-z0-9_.-' '_').last"
now="$(date -u +%s)"
if [[ -f "$stamp_file" ]]; then
  last="$(cat "$stamp_file" 2>/dev/null || echo 0)"
  if [[ "$last" =~ ^[0-9]+$ ]] && ((now - last < THROTTLE_SECONDS)); then
    echo "NOTIFY_THROTTLED code=$code"
    exit 0
  fi
fi

ALERT_NTFY_URL=""
if [[ -r "$ENV_FILE" ]]; then
  # shellcheck disable=SC1090
  . "$ENV_FILE"
fi
if [[ -z "${ALERT_NTFY_URL:-}" ]]; then
  echo "NOTIFY_NOT_CONFIGURED code=$code" >&2
  exit 3
fi

body="code=$code host=mel at=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
if [[ -n "$detail" ]]; then
  body="$body $detail"
fi

# A URL do tópico é segredo: vai pelo arquivo de configuração do curl (stdin
# via process substitution), nunca pela linha de comando.
if curl --fail --silent --show-error --max-time 20 \
  --config <(printf 'url = "%s"\n' "$ALERT_NTFY_URL") \
  -H "Title: Silmer backup: $code" \
  -H 'Priority: high' \
  -H 'Tags: warning' \
  --data-binary "$body" >/dev/null 2>&1; then
  printf '%s\n' "$now" >"$stamp_file"
  echo "NOTIFY_SENT code=$code"
else
  echo "NOTIFY_FAILED code=$code" >&2
  exit 4
fi
