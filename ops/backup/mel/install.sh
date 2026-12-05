#!/usr/bin/env bash
# INT-3 / T07.3 — instalador idempotente do receptor de backup no mel.
# Uso (no mel, a partir de uma cópia do repositório):
#   sudo ops/backup/mel/install.sh [--rotate-htpasswd]
#
# Pré-requisitos, criados pelo operador a partir do escrow (root, 0600):
#   /etc/silmer-backup/restic.pass     senha do repositório restic
#   /etc/silmer-backup/rest-user.pass  senha HTTP do usuário silmer-vps
#   /etc/silmer-backup/env             ALERT_NTFY_URL (modelo: env.example)
# Docker (com compose v2), restic, curl, jq e flock instalados.
#
# Imprime apenas caminhos e estados; nunca imprime senha nem URL do ntfy.
set -euo pipefail
umask 077

readonly SOURCE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
readonly CONFIG_DIR="/etc/silmer-backup"
readonly HTPASSWD_DIR="$CONFIG_DIR/htpasswd"
readonly HTPASSWD_FILE="$HTPASSWD_DIR/.htpasswd"
readonly RESTIC_PASSWORD_FILE="$CONFIG_DIR/restic.pass"
readonly REST_USER_PASSWORD_FILE="$CONFIG_DIR/rest-user.pass"
readonly ENV_FILE="$CONFIG_DIR/env"
readonly DATA_ROOT="/srv/silmer-backup"
readonly REST_ROOT="$DATA_ROOT/rest"
readonly REPO="$REST_ROOT/silmer-vps"
readonly STATE_DIR="/var/lib/silmer-backup"
readonly CACHE_DIR="/var/cache/silmer-backup"
readonly COMPOSE_DIR="/opt/silmer-backup"
readonly REST_USER="silmer-vps"

rotate_htpasswd="no"
case "${1:-}" in
  '') ;;
  --rotate-htpasswd) rotate_htpasswd="yes" ;;
  *)
    echo "usage: install.sh [--rotate-htpasswd]" >&2
    exit 2
    ;;
esac

status() { printf '%-28s %s\n' "$1" "$2"; }
fail() {
  status "ERROR" "$1" >&2
  exit 1
}

[[ "$(id -u)" == "0" ]] || fail "RUN_AS_ROOT"

for dependency in docker restic curl jq flock systemctl install; do
  command -v "$dependency" >/dev/null 2>&1 || fail "MISSING_DEPENDENCY:$dependency"
done
docker compose version >/dev/null 2>&1 || fail "MISSING_DEPENDENCY:docker-compose-v2"

if grep -q 'REPLACE_WITH_RESOLVED_DIGEST' "$SOURCE_DIR/compose.yaml"; then
  fail "IMAGE_DIGEST_PLACEHOLDER (resolva o digest do rest-server em compose.yaml)"
fi
rest_image="$(sed -n 's/^[[:space:]]*image:[[:space:]]*//p' "$SOURCE_DIR/compose.yaml" | head -n 1)"
[[ "$rest_image" =~ @sha256:[0-9a-f]{64}$ ]] || fail "IMAGE_NOT_PINNED_BY_DIGEST"

# 1. Diretórios com permissão mínima.
install -d -m 0700 -o root -g root "$CONFIG_DIR" "$HTPASSWD_DIR" "$DATA_ROOT" \
  "$REST_ROOT" "$STATE_DIR" "$CACHE_DIR" "$CACHE_DIR/restic"
install -d -m 0755 -o root -g root "$COMPOSE_DIR"
status "directories" "ok"

# 2. Segredos que o operador precisa ter criado.
for secret in "$RESTIC_PASSWORD_FILE" "$REST_USER_PASSWORD_FILE"; do
  [[ -s "$secret" ]] || fail "MISSING_SECRET_FILE:$secret"
  chown root:root "$secret"
  chmod 0600 "$secret"
done
if [[ ! -f "$ENV_FILE" ]]; then
  install -m 0600 -o root -g root "$SOURCE_DIR/env.example" "$ENV_FILE"
  status "$ENV_FILE" "created-from-template (preencha ALERT_NTFY_URL)"
else
  chown root:root "$ENV_FILE"
  chmod 0600 "$ENV_FILE"
  status "$ENV_FILE" "present"
fi

# 3. Scripts e units.
for script in silmer-backup-maintain.sh silmer-backup-check.sh \
  silmer-backup-freshness.sh silmer-backup-notify.sh silmer-backup-agent-env.sh; do
  install -m 0750 -o root -g root "$SOURCE_DIR/bin/$script" "/usr/local/bin/$script"
done
status "/usr/local/bin/silmer-backup-*" "installed"
for unit in "$SOURCE_DIR"/systemd/*.service "$SOURCE_DIR"/systemd/*.timer; do
  install -m 0644 -o root -g root "$unit" "/etc/systemd/system/$(basename "$unit")"
done
systemctl daemon-reload
status "/etc/systemd/system/silmer-backup-*" "installed"
install -m 0644 -o root -g root "$SOURCE_DIR/compose.yaml" "$COMPOSE_DIR/compose.yaml"
status "$COMPOSE_DIR/compose.yaml" "installed"

# 4. Permite publicar no IP da tailnet antes de o tailscaled subir no boot.
sysctl_file="/etc/sysctl.d/90-silmer-backup.conf"
printf 'net.ipv4.ip_nonlocal_bind = 1\n' >"$sysctl_file.tmp"
chmod 0644 "$sysctl_file.tmp"
mv "$sysctl_file.tmp" "$sysctl_file"
sysctl --quiet --load "$sysctl_file"
status "$sysctl_file" "applied"

# 5. htpasswd do usuário silmer-vps (bcrypt; senha só via stdin).
if [[ ! -s "$HTPASSWD_FILE" || "$rotate_htpasswd" == "yes" ]] ||
  ! grep -q "^$REST_USER:" "$HTPASSWD_FILE"; then
  tmp_htpasswd="$(mktemp "$HTPASSWD_DIR/.htpasswd.XXXXXX")"
  if command -v htpasswd >/dev/null 2>&1; then
    htpasswd -niB "$REST_USER" <"$REST_USER_PASSWORD_FILE" | sed '/^$/d' >"$tmp_htpasswd"
  else
    docker run --rm -i --network none --entrypoint htpasswd "$rest_image" \
      -niB "$REST_USER" <"$REST_USER_PASSWORD_FILE" | sed '/^$/d' >"$tmp_htpasswd"
  fi
  grep -Eq "^${REST_USER}:[\$]2[aby][\$]" "$tmp_htpasswd" || {
    rm -f "$tmp_htpasswd"
    fail "HTPASSWD_GENERATION_FAILED"
  }
  chmod 0600 "$tmp_htpasswd"
  mv "$tmp_htpasswd" "$HTPASSWD_FILE"
  status "$HTPASSWD_FILE" "written"
else
  status "$HTPASSWD_FILE" "present"
fi

# 6. Repositório restic (versão 2) se ainda não existir.
if [[ -f "$REPO/config" ]]; then
  status "$REPO" "present"
else
  install -d -m 0700 -o root -g root "$REPO"
  restic init --repo "$REPO" --password-file "$RESTIC_PASSWORD_FILE" \
    --repository-version 2 --quiet >/dev/null
  status "$REPO" "initialized"
fi

# 7. rest-server.
docker compose --project-directory "$COMPOSE_DIR" -f "$COMPOSE_DIR/compose.yaml" \
  up -d --quiet-pull >/dev/null
status "rest-server" "$(docker compose --project-directory "$COMPOSE_DIR" \
  -f "$COMPOSE_DIR/compose.yaml" ps --format '{{.State}}' rest-server 2>/dev/null || echo unknown)"

# 8. Timers.
systemctl enable --now silmer-backup-maintain.timer silmer-backup-check.timer \
  silmer-backup-freshness.timer >/dev/null 2>&1
for timer in silmer-backup-maintain.timer silmer-backup-check.timer silmer-backup-freshness.timer; do
  status "$timer" "$(systemctl is-active "$timer" 2>/dev/null || true)"
done

status "install" "done"
