#!/usr/bin/env bash
# INT-3 / T07.3 — imprime, para o OPERADOR HUMANO colar no EasyPanel
# (silmer-backup → Ambiente) e no escrow, as variáveis do agente que nascem no
# mel. Contém segredos: rode só num terminal seu, nunca em log, CI ou agente.
#   sudo silmer-backup-agent-env.sh
set -euo pipefail
umask 077

readonly CONFIG_DIR="/etc/silmer-backup"
readonly TAILNET_ADDRESS="${SILMER_BACKUP_TAILNET_ADDRESS:-100.68.136.88:8000}"
readonly REST_USER="silmer-vps"

[[ "$(id -u)" == "0" ]] || {
  echo "RUN_AS_ROOT" >&2
  exit 1
}
[[ -t 1 ]] || {
  echo "REFUSING_NON_TERMINAL_OUTPUT" >&2
  exit 1
}

restic_password="$(<"$CONFIG_DIR/restic.pass")"
rest_password="$(<"$CONFIG_DIR/rest-user.pass")"
# shellcheck disable=SC1091
ntfy_url="$(. "$CONFIG_DIR/env" && printf '%s' "${ALERT_NTFY_URL:-}")"

printf 'RESTIC_PASSWORD=%s\n' "$restic_password"
printf 'RESTIC_REMOTE_REPOSITORY=rest:http://%s:%s@%s/%s/\n' \
  "$REST_USER" "$rest_password" "$TAILNET_ADDRESS" "$REST_USER"
printf 'ALERT_NTFY_URL=%s\n' "$ntfy_url"
