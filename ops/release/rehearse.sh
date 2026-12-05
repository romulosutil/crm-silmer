#!/usr/bin/env bash
set -euo pipefail

# Runs on the disposable CI VM. Uses a dedicated Docker network, database and
# registry and a local bare repository in place of the EasyPanel webhook.
base_image="${1:?Pass the local runtime image}"
migrator="$(realpath "$(dirname "$0")/migrate-expand.sh")"
drill="$(mktemp -d)"
name="crm-release-drill-${drill##*.}"
db="$name-db"
registry="$name-registry"
api="$name-api"
worker="$name-worker"
trap 'docker rm -f -v "$api" "$worker" "$db" "$registry" >/dev/null 2>&1 || true
      docker network rm "$name" >/dev/null 2>&1 || true
      rm -rf -- "$drill"' EXIT

until_ready() {
  for ((attempt = 0; attempt < 75; attempt++)); do
    if "$@"; then return; fi
    sleep 1
  done
  return 1
}

git init -q "$drill/source"
git init -q --bare "$drill/deployments"
cd "$drill/source"
git config user.name 'Release rehearsal'
git config user.email 'release-drill@example.invalid'
git commit -qm 'Previous runtime' --allow-empty
previous_sha="$(git rev-parse HEAD)"
git remote add easy "$drill/deployments"
release_ref=refs/heads/easypanel-release
git push -q easy "$previous_sha:$release_ref"
git commit -qm 'Candidate runtime' --allow-empty
candidate_sha="$(git rev-parse HEAD)"

docker network create --internal "$name" >/dev/null
docker run -d --name "$db" --network "$name" -e POSTGRES_PASSWORD=synthetic \
  -e POSTGRES_DB=crm_release_drill \
  postgres:17-alpine@sha256:b0f9560a2de083e2cc7382e75f808c7381a32852a7ec49117deedb300e552b24 >/dev/null
docker run -d --name "$registry" -p 127.0.0.1::5000 \
  registry:3@sha256:82f6ff4a7f982960c8aa51617fea3aabc485df6e55cce80d22deb1de36f1bc3c >/dev/null
db_query() {
  docker exec "$db" psql -U postgres -d crm_release_drill -qAt -v ON_ERROR_STOP=1 -c "$1"
}
until_ready db_query 'SELECT 1' >/dev/null 2>&1
registry_addr="$(docker port "$registry" 5000/tcp)"
until_ready curl -fsS "http://$registry_addr/v2/" >/dev/null 2>&1
export CRM_MIGRATION_CONFIG="$drill/migration.env"
cat > "$CRM_MIGRATION_CONFIG" <<EOF
CRM_RUNTIME_REPOSITORY=$registry_addr/runtime
CRM_MIGRATION_NETWORK=$name
DATABASE_URL=postgres://postgres:synthetic@$db:5432/crm_release_drill
EOF
source "$CRM_MIGRATION_CONFIG"
export DATABASE_URL
consumer_env="$drill/consumers.env"
cat > "$consumer_env" <<'EOF'
APP_ORIGIN=https://crm-release-drill.example.invalid
APP_BASE_URL=https://crm-release-drill.example.invalid
FAB_CODE=01
PRIVATE_MEDIA_ROOT=/var/lib/crm-legacy-media
PRIVATE_MEDIA_MAX_BYTES=10485760
PRIVATE_MEDIA_MAX_FILE_BYTES=1048576
N8N_COMMAND_URL=https://127.0.0.1:1/disabled
N8N_COMMAND_CLIENT_ID=synthetic
EOF
for setting in IDENTITY_BOOTSTRAP_TOKEN AUTH_THROTTLE_HMAC_KEY \
  IDEMPOTENCY_ENVELOPE_KEY HANDOFF_ENVELOPE_KEY OPERATION_CURSOR_HMAC_KEY \
  CONTACT_IDENTITY_ENVELOPE_KEY CONTACT_IDENTITY_LOOKUP_KEY INBOX_MESSAGE_ENVELOPE_KEY \
  N8N_INTEGRATION_ENVELOPE_KEY N8N_COMMAND_CLIENT_SECRET; do
  printf '%s=%s\n' "$setting" "$(openssl rand -base64 32 | tr -- '+/' '-_' | tr -d '=\n')" >> "$consumer_env"
done
previous_image="$CRM_RUNTIME_REPOSITORY:previous"
candidate_image="$CRM_RUNTIME_REPOSITORY:candidate"

printf 'FROM %s\nLABEL org.opencontainers.image.revision=%s\n' "$base_image" "$previous_sha" |
  docker build --builder default -q --network=none -t "$previous_image" -f - "$drill" >/dev/null
cat > "$drill/9999_release_gate.expand.sql" <<'SQL'
CREATE TABLE crm.release_gate_proof (id integer PRIMARY KEY);
ALTER TABLE crm.release_gate_prerequisite ADD COLUMN expanded boolean;
SQL
cat > "$drill/Dockerfile" <<EOF
FROM $previous_image
LABEL org.opencontainers.image.revision=$candidate_sha
COPY 9999_release_gate.expand.sql /app/modules/database/migrations/
EOF
docker build --builder default -q --network=none -t "$candidate_image" "$drill" >/dev/null
publish_image() {
  local digest
  digest="$(docker push "$1" | awk '/digest: sha256:/ {print $3}')" || return
  [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] || return 1
  printf '%s@%s\n' "$CRM_RUNTIME_REPOSITORY" "$digest"
}
previous_ref="$(publish_image "$previous_image")"
candidate_ref="$(publish_image "$candidate_image")"
[[ "$previous_ref" != "$candidate_ref" ]]

expand() {
  SSH_ORIGINAL_COMMAND="expand $1 ${2##*@}" bash "$migrator"
}
promote_candidate() {
  expand "$candidate_sha" "$candidate_ref" &&
    git push -q easy "$candidate_sha:$release_ref"
}
deployed_sha() {
  git --git-dir="$drill/deployments" rev-parse "$release_ref"
}
api_ready() {
  docker exec "$api" node runtime-healthcheck.mjs http://127.0.0.1:3000/api/health/ready
}
consumer_health() {
  api_ready &&
    [[ "$(db_query "SELECT count(*) FROM crm.operational_worker_health
        WHERE heartbeat_at >= '$1' AND poll_completed_at >= '$1'")" -gt 0 ]]
}
start_consumers() {
  local image="$1" revision="$2" started_at consumer
  started_at="$(db_query 'SELECT clock_timestamp()')"
  docker run -d --name "$api" --network "$name" --env-file "$consumer_env" -e DATABASE_URL "$image" >/dev/null
  docker run -d --name "$worker" --network "$name" --no-healthcheck -e DATABASE_URL \
    --env-file "$consumer_env" "$image" node apps/worker/src/worker.js >/dev/null
  if ! until_ready consumer_health "$started_at" 2>/dev/null; then
    docker logs "$api" >&2
    docker logs "$worker" >&2
    return 1
  fi
  for consumer in "$api" "$worker"; do
    [[ "$(docker inspect --format '{{ .Config.Image }}' "$consumer")" == "$image" ]]
    [[ "$(docker inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "$consumer")" == "$revision" ]]
  done
}

expand "$previous_sha" "$previous_ref"
start_consumers "$previous_ref" "$previous_sha"
if promote_candidate; then
  echo 'Promotion unexpectedly succeeded with a broken migration' >&2
  exit 1
fi
[[ "$(deployed_sha)" == "$previous_sha" ]]
[[ "$(db_query "SELECT to_regclass('crm.release_gate_proof') IS NULL")" == t ]]
[[ "$(db_query "SELECT count(*) FROM crm_meta.schema_migrations WHERE version='9999'")" == 0 ]]
api_ready
echo 'Failed expand rolled back its DDL and kept the previous SHA deployed'

db_query 'CREATE TABLE crm.release_gate_prerequisite (id integer PRIMARY KEY)'
promote_candidate
[[ "$(deployed_sha)" == "$candidate_sha" ]]
checksum="$(sha256sum "$drill/9999_release_gate.expand.sql" | cut -d' ' -f1)"
[[ "$(db_query "SELECT checksum FROM crm_meta.schema_migrations WHERE version='9999'")" == "$checksum" ]]
api_ready
docker rm -f "$api" "$worker" >/dev/null
start_consumers "$candidate_ref" "$candidate_sha"
echo 'Candidate promoted after expand; readiness and a fresh worker poll confirmed'
repeat="$(expand "$candidate_sha" "$candidate_ref")"
[[ "$repeat" == *'"applied_count":0'* ]]
echo 'Repeating the candidate expand was a no-op'

docker rm -f "$api" "$worker" >/dev/null
start_consumers "$previous_ref" "$previous_sha"
[[ "$(db_query "SELECT checksum FROM crm_meta.schema_migrations WHERE version='9999'")" == "$checksum" ]]
echo 'Rolled back both consumers to the previous digest on the expanded schema'
