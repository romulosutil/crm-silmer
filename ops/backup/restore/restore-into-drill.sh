#!/usr/bin/env bash
# INT-3 / T07.3 — sobe o snapshot restaurado na stack isolada do drill.
# Rodar como root num host LIMPO e isolado, depois de restore-snapshot.sh.
#
# Variáveis:
#   RESTORE_TARGET               saída de restore-snapshot.sh (verify aprovado)
#   DRILL_CONFIRM_ISOLATED_HOST  precisa ser `yes`
#   SILMER_ESCROW_DIR            padrão /root/silmer-escrow (api.env, worker.env,
#                                n8n.env, evolution.env, drill.env)
#   DRILL_ENV_FILE               padrão $SILMER_ESCROW_DIR/drill.env
#   DRILL_DATA_ROOT              padrão /srv/silmer-drill (volumes extraídos)
#   API_IMAGE WORKER_IMAGE EDGE_WEB_IMAGE N8N_IMAGE EVOLUTION_IMAGE
#                                refs presas por @sha256 (digests aprovados)
#   TOOLS_IMAGE PROXY_IMAGE      rclone e caddy por digest (sem placeholder)
#   API_READY_TIMEOUT_SECONDS    padrão 900
#   NODE_BIN                     node >= 22 (padrão: node)
#
# Ordem, com horário de cada passo em timings.json:
#   preflight → data-services → create-databases → restore-{crm,n8n,evolution}
#   → deactivate-n8n-workflows → disable-evolution-webhooks → push-buckets
#   → extract-volumes → reapply-ledger → start-apps → wait-api-ready → smoke
set -euo pipefail
umask 077

KIT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
readonly KIT_DIR
NODE_BIN="${NODE_BIN:-node}"
# shellcheck source=lib.sh
. "$KIT_DIR/lib.sh"

[[ -n "${RESTORE_TARGET:-}" && -d "$RESTORE_TARGET" ]] || fail "RESTORE_TARGET_MISSING"
RESTORE_TARGET="$(cd "$RESTORE_TARGET" && pwd)"
readonly RESTORE_TARGET
export SILMER_ESCROW_DIR="${SILMER_ESCROW_DIR:-/root/silmer-escrow}"
export DRILL_ENV_FILE="${DRILL_ENV_FILE:-$SILMER_ESCROW_DIR/drill.env}"
export DRILL_DATA_ROOT="${DRILL_DATA_ROOT:-/srv/silmer-drill}"
export DRILL_COMPOSE_FILE="$KIT_DIR/drill-compose.yaml"
export DRILL_PROJECT="silmer-drill"
export DRILL_LOG_DIR="$RESTORE_TARGET/logs"
export RESTORE_DIR="$RESTORE_TARGET/snapshot"
export TIMINGS="$RESTORE_TARGET/timings.json"
readonly WORK_DIR="$RESTORE_DIR/state/work/current"
readonly LOGS="$DRILL_LOG_DIR"
readonly API_READY_TIMEOUT_SECONDS="${API_READY_TIMEOUT_SECONDS:-900}"
readonly name_pattern='^[a-z_][a-z0-9_]{0,62}$'

[[ -r "$DRILL_ENV_FILE" ]] || fail "DRILL_ENV_FILE_MISSING"
set -a
# shellcheck source=/dev/null
. "$DRILL_ENV_FILE"
set +a

dc() {
  docker compose --project-name "$DRILL_PROJECT" --file "$DRILL_COMPOSE_FILE" \
    --env-file "$DRILL_ENV_FILE" "$@"
}

container_of() {
  local id
  id="$(dc ps -q "$1")"
  [[ -n "$id" ]] || return 1
  printf '%s' "$id"
}

preflight() {
  [[ "$(id -u)" == "0" ]] || return 1
  [[ "${DRILL_CONFIRM_ISOLATED_HOST:-}" == "yes" ]] || {
    echo "PREFLIGHT code=ISOLATED_HOST_NOT_CONFIRMED" >&2
    return 1
  }
  # Nunca no host de produção: EasyPanel usa Docker Swarm e /etc/easypanel.
  if [[ -e /etc/easypanel ]] ||
    [[ "$(docker info --format '{{.Swarm.LocalNodeState}}' 2>/dev/null)" == "active" ]]; then
    echo "PREFLIGHT code=PRODUCTION_LIKE_HOST" >&2
    return 1
  fi
  for dependency in docker tar "$NODE_BIN"; do
    command -v "$dependency" >/dev/null 2>&1 || {
      echo "PREFLIGHT code=MISSING_DEPENDENCY:$dependency" >&2
      return 1
    }
  done
  grep -q '"passed": true' "$RESTORE_TARGET/verify-result.json" || {
    echo "PREFLIGHT code=VERIFY_NOT_PASSED" >&2
    return 1
  }
  local image_var
  for image_var in API_IMAGE WORKER_IMAGE EDGE_WEB_IMAGE N8N_IMAGE EVOLUTION_IMAGE; do
    [[ "${!image_var:-}" =~ @sha256:[0-9a-f]{64}$ ]] || {
      echo "PREFLIGHT code=IMAGE_NOT_PINNED:$image_var" >&2
      return 1
    }
  done
  if dc --profile tools config --images 2>/dev/null | grep -q 'REPLACE_WITH_RESOLVED_DIGEST'; then
    echo "PREFLIGHT code=IMAGE_DIGEST_PLACEHOLDER" >&2
    return 1
  fi
  local name_var
  for name_var in CRM_DB_NAME CRM_DB_USER N8N_DB_NAME N8N_DB_USER EVOLUTION_DB_NAME EVOLUTION_DB_USER; do
    [[ "${!name_var:-}" =~ $name_pattern ]] || {
      echo "PREFLIGHT code=INVALID_NAME:$name_var" >&2
      return 1
    }
  done
  local escrow
  for escrow in api.env worker.env n8n.env evolution.env; do
    [[ -r "$SILMER_ESCROW_DIR/$escrow" ]] || {
      echo "PREFLIGHT code=ESCROW_FILE_MISSING:$escrow" >&2
      return 1
    }
  done
  kit check-safety-env "$KIT_DIR/drill-safety.env"
  # Nada de compose sobrando de um drill anterior (volumes inclusive).
  [[ -z "$(dc ps -aq 2>/dev/null)" ]] || {
    echo "PREFLIGHT code=DRILL_STACK_ALREADY_EXISTS" >&2
    return 1
  }
  local volume_dir
  for volume_dir in n8n-data evolution-instances; do
    if [[ -d "$DRILL_DATA_ROOT/$volume_dir" && -n "$(ls -A "$DRILL_DATA_ROOT/$volume_dir")" ]]; then
      echo "PREFLIGHT code=DRILL_DATA_NOT_EMPTY:$volume_dir" >&2
      return 1
    fi
  done
  dc --profile tools pull --quiet >>"$LOGS/compose.log" 2>&1
}

start_data_services() {
  dc up -d --wait crm-postgres n8n-db evolution-db rustfs >>"$LOGS/compose.log" 2>&1
}

# create_database <service> <db> <role> <password>
# SQL pelo stdin (a senha nunca vai para a linha de comando).
create_database() {
  local service="$1" database="$2" role="$3" password="$4"
  local escaped="${password//\'/\'\'}"
  dc exec -T "$service" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres \
    >>"$LOGS/psql.log" 2>&1 <<SQL
SELECT format('CREATE ROLE %I LOGIN', '$role')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '$role') \gexec
ALTER ROLE "$role" WITH LOGIN PASSWORD '$escaped';
SELECT format('CREATE DATABASE %I OWNER %I', '$database', '$role')
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = '$database') \gexec
SQL
}

create_databases() {
  create_database crm-postgres "$CRM_DB_NAME" "$CRM_DB_USER" "$CRM_DB_PASSWORD"
  create_database n8n-db "$N8N_DB_NAME" "$N8N_DB_USER" "$N8N_DB_PASSWORD"
  create_database evolution-db "$EVOLUTION_DB_NAME" "$EVOLUTION_DB_USER" "$EVOLUTION_DB_PASSWORD"
}

# restore_dump <host> <db> <role> <dump>
# pg_restore 17 (do crm-postgres) para os três bancos: o dump vem do pg_dump 17
# e o pg_restore 16 do evolution-db não lê o formato. stderr só no log local.
restore_dump() {
  local host="$1" database="$2" role="$3" dump="$4" container
  container="$(container_of crm-postgres)"
  PGPASSWORD="$POSTGRES_SUPERUSER_PASSWORD" docker exec -i -e PGPASSWORD "$container" \
    pg_restore --host "$host" --username postgres --dbname "$database" \
    --no-owner --no-privileges --role "$role" --exit-on-error \
    "/restore/dumps/$dump" >>"$LOGS/pg_restore-${dump%.dump}.log" 2>&1
}

restore_crm() { restore_dump crm-postgres "$CRM_DB_NAME" "$CRM_DB_USER" crm.dump; }
restore_n8n() { restore_dump n8n-db "$N8N_DB_NAME" "$N8N_DB_USER" n8n.dump; }
restore_evolution() {
  restore_dump evolution-db "$EVOLUTION_DB_NAME" "$EVOLUTION_DB_USER" evolution.dump
}

deactivate_n8n_workflows() {
  local remaining
  remaining="$(dc exec -T n8n-db psql -X -q -At -v ON_ERROR_STOP=1 -U postgres \
    -d "$N8N_DB_NAME" -f - <"$KIT_DIR/sql/n8n-deactivate-workflows.sql" 2>>"$LOGS/psql.log")"
  [[ "$(printf '%s' "$remaining" | tail -n 1)" == "0" ]]
}

disable_evolution_webhooks() {
  dc exec -T evolution-db psql -X -q -v ON_ERROR_STOP=1 -U postgres \
    -d "$EVOLUTION_DB_NAME" -f - <"$KIT_DIR/sql/evolution-disable-webhooks.sql" \
    >>"$LOGS/psql.log" 2>&1
}

push_buckets() {
  local bucket
  while IFS= read -r bucket; do
    [[ -n "$bucket" ]] || continue
    dc run --rm -T --no-deps tools mkdir "drill:$bucket" >>"$LOGS/rclone.log" 2>&1
    if [[ -d "$RESTORE_DIR/state/mirror/$bucket" ]]; then
      dc run --rm -T --no-deps tools copy "/mirror/$bucket" "drill:$bucket" \
        --transfers 8 >>"$LOGS/rclone.log" 2>&1
    fi
  done < <(kit manifest-buckets "$WORK_DIR/manifest.json")
}

extract_volumes() {
  local name tarball
  for name in n8n-data evolution-instances; do
    tarball="$WORK_DIR/volumes/$name.tar"
    [[ -f "$tarball" ]]
    install -d -m 0700 "$DRILL_DATA_ROOT/$name"
    # GNU tar já remove `/` inicial e recusa `..`; sem donos do arquivo.
    tar --extract --file "$tarball" --directory "$DRILL_DATA_ROOT/$name" \
      --no-same-owner >>"$LOGS/tar.log" 2>&1
    # n8n (node) e Evolution rodam como 1000:1000.
    chown -R 1000:1000 "$DRILL_DATA_ROOT/$name"
  done
}

reapply_ledger() {
  "$NODE_BIN" "$KIT_DIR/reapply-ledger.mjs" \
    --ledger "$RESTORE_TARGET/ledger-newest/state/work/current/ledger/deletions.ndjson" \
    --out "$RESTORE_TARGET/reapply-result.json" >/dev/null
}

start_apps() {
  dc up -d api worker edge-web n8n evolution proxy >>"$LOGS/compose.log" 2>&1
}

wait_api_ready() {
  local deadline=$((SECONDS + API_READY_TIMEOUT_SECONDS))
  while ((SECONDS < deadline)); do
    if dc exec -T api node runtime-healthcheck.mjs \
      http://127.0.0.1:3000/api/health/ready >/dev/null 2>&1; then
      return 0
    fi
    sleep 5
  done
  return 1
}

smoke() {
  "$NODE_BIN" "$KIT_DIR/smoke-drill.mjs" --restore-target "$RESTORE_TARGET" >/dev/null
}

step preflight preflight
step data-services start_data_services
step create-databases create_databases
step restore-crm restore_crm
step restore-n8n restore_n8n
step restore-evolution restore_evolution
step deactivate-n8n-workflows deactivate_n8n_workflows
step disable-evolution-webhooks disable_evolution_webhooks
step push-buckets push_buckets
step extract-volumes extract_volumes
step reapply-ledger reapply_ledger
step start-apps start_apps
step wait-api-ready wait_api_ready
step smoke smoke

printf 'DRILL_OK result=%s\n' "$RESTORE_TARGET/drill-result.json"
