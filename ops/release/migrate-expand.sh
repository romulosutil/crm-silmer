#!/usr/bin/env bash
set -euo pipefail

# Installed as an SSH forced command on the migration host.
if [[ ! "${SSH_ORIGINAL_COMMAND:-}" =~ ^expand\ ([0-9a-f]{40})\ (sha256:[0-9a-f]{64})$ ]]; then
  echo 'Expected expand <commit SHA> <runtime digest>' >&2
  exit 1
fi
revision="${BASH_REMATCH[1]}"
digest="${BASH_REMATCH[2]}"

# Operator-owned configuration. Never source files from the candidate image.
source "${CRM_MIGRATION_CONFIG:-/etc/crm-silmer/release-migration.env}"
: "${CRM_RUNTIME_REPOSITORY:?}" "${CRM_MIGRATION_NETWORK:?}" "${DATABASE_URL:?}"
export DATABASE_URL
export PGOPTIONS='-c lock_timeout=15000 -c statement_timeout=300000'
image="$CRM_RUNTIME_REPOSITORY@$digest"

docker pull "$image" >/dev/null
image_revision="$(docker image inspect \
  --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "$image")"
if [[ "$image_revision" != "$revision" ]]; then
  echo 'Runtime image revision differs from the candidate SHA' >&2
  exit 1
fi

printf 'Starting expand for %s with %s\n' "$revision" "$image"
# Use the canonical migrator. Its raw errors can contain database details.
if ! result="$(docker run --rm --pull=never --log-driver=none --network "$CRM_MIGRATION_NETWORK" \
    --env DATABASE_URL --env PGOPTIONS --entrypoint node "$image" \
    /app/modules/database/src/cli.js --phase=expand 2>&1)"; then
  echo 'Expand failed for the candidate. Inspect the database privately.' >&2
  exit 1
fi
if [[ ! "$result" =~ ^\{\"applied_count\":[0-9]+,\"phase\":\"expand\",\"status\":\"ok\"\}$ ]]; then
  echo 'Expected a successful expand result from the candidate' >&2
  exit 1
fi
printf 'Expand complete for %s: %s\n' "$revision" "$result"
