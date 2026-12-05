#!/usr/bin/env bash
# Synthetic end-to-end of the off-host backup agent (INT-3 / T07.3).
#
# Requires a Linux host with Docker Compose v2 and Internet access for the
# image pulls/build only (the compose network itself is internal). The agent
# image build pins the official checksums in the Dockerfile.
#
# Flow: cycle 1 -> delete one object + audit `order.file.remove` -> cycle 2,
# then assert two snapshots on the append-only remote, a valid manifest whose
# hashes match a restore, ledger entries for both deletions, and that the
# agent credential cannot `forget` on the remote. Prints PASS/FAIL lines only.
set -euo pipefail

cd "$(dirname "$0")"
PROJECT=silmer-backup-e2e
compose() { docker compose -p "$PROJECT" -f compose.yaml "$@"; }

WORK=$(mktemp -d)
failures=0

cleanup() {
  compose down -v --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

pass() { printf 'PASS %s\n' "$1"; }
fail() {
  printf 'FAIL %s\n' "$1"
  failures=$((failures + 1))
}
# Prints only the error codes of the last cycle (never data values).
cycle_codes() { grep '"event":"cycle.end"' "$1" | tail -n 1 | sed -n 's/.*"errors":\(\[[^]]*\]\).*/\1/p'; }

tool() { compose run --rm --no-deps -T tool "$1"; }

OBJ_DIR=orders/00000000-0000-4000-8000-0000000000a1
DELETED_KEY=$OBJ_DIR/00000000-0000-4000-8000-0000000000f2

# --- infrastructure -------------------------------------------------------
compose pull --quiet pg-crm pg-n8n pg-evolution s3 rest-server >/dev/null
compose build --quiet agent >/dev/null
compose up -d --wait pg-crm pg-n8n pg-evolution s3 >/dev/null
compose run --rm --no-deps -T --entrypoint sh rest-server -c \
  'htpasswd -B -b -c /data/.htpasswd agent synthetic-e2e-rest-only >/dev/null 2>&1' \
  >/dev/null
compose up -d rest-server >/dev/null

# Wait for the REST server (401 without credentials means it is up).
tool 'for i in $(seq 1 60); do
  node -e "fetch(\"http://rest-server:8000/\").then(r => process.exit(r.status < 500 ? 0 : 1), () => process.exit(1))" && exit 0
  sleep 1
done; exit 1' >/dev/null || {
  fail 'rest-server reachable'
  exit 1
}

# --- synthetic sources ------------------------------------------------------
tool "set -e
  rclone mkdir rustfs:crm-silmer-arquivos
  rclone mkdir rustfs:crm-silmer-chat-e2e
  for n in 1 2 3; do
    printf 'synthetic artwork %s\n' \"\$n\" | rclone rcat rustfs:crm-silmer-arquivos/$OBJ_DIR/00000000-0000-4000-8000-0000000000f\$n
  done
  printf 'synthetic chat media\n' | rclone rcat rustfs:crm-silmer-chat-e2e/chat/00000000-0000-4000-8000-0000000000c1
  mkdir -p /sources/n8n/binaryData /sources/evolution-instances/instance-e2e
  printf 'synthetic n8n config\n' > /sources/n8n/config
  printf 'synthetic binary\n' > /sources/n8n/binaryData/blob-1
  printf '{\"synthetic\":true}\n' > /sources/evolution-instances/instance-e2e/creds.json
  RESTIC_REPOSITORY=\"\$RESTIC_REMOTE_REPOSITORY\" restic init >/dev/null 2>&1" >/dev/null
pass 'synthetic sources and remote repository ready'

# --- cycle 1 ------------------------------------------------------------------
if compose run --rm --no-deps -T agent >"$WORK/cycle1.log" 2>/dev/null; then
  pass 'cycle 1 exit 0'
else
  fail "cycle 1 exit 0 (codes: $(cycle_codes "$WORK/cycle1.log"))"
fi

# --- mutations between cycles -------------------------------------------------
tool "rclone deletefile rustfs:crm-silmer-arquivos/$DELETED_KEY" >/dev/null
compose exec -T pg-crm psql -X -q -U postgres -d crm -v ON_ERROR_STOP=1 -c \
  "INSERT INTO crm.audit_events (id, actor_id, action, target_type, target_id, version, reason, correlation_id)
   VALUES ('aud-e2e-remove', 'usr-e2e', 'order.file.remove', 'order', 'ord-1', 'fil-e2e-2', 'synthetic', 'cor-e2e-1')" \
  >/dev/null

# --- cycle 2 ------------------------------------------------------------------
if compose run --rm --no-deps -T agent >"$WORK/cycle2.log" 2>/dev/null; then
  pass 'cycle 2 exit 0'
else
  fail "cycle 2 exit 0 (codes: $(cycle_codes "$WORK/cycle2.log"))"
fi

# --- assertions -----------------------------------------------------------------
count_remote_snapshots() {
  tool 'RESTIC_REPOSITORY="$RESTIC_REMOTE_REPOSITORY" restic snapshots --json --tag silmer 2>/dev/null |
    node -e "let s=\"\"; process.stdin.on(\"data\", d => s += d).on(\"end\", () => console.log(JSON.parse(s).length))"' \
    2>/dev/null || echo 'error'
}

snapshots=$(count_remote_snapshots)
if [ "$snapshots" = "2" ]; then pass 'remote holds 2 snapshots'; else fail "remote holds 2 snapshots (got $snapshots)"; fi

status=$(tool 'node -e "const s = require(\"/state/status.json\"); console.log([s.lastError === null, s.pendingRemoteSnapshots === 0, s.consecutiveFailures === 0].every(Boolean) ? \"ok\" : \"bad\")"' 2>/dev/null || echo 'error')
if [ "$status" = "ok" ]; then pass 'status.json clean after cycle 2'; else fail 'status.json clean after cycle 2'; fi

# Restore the latest snapshot from the remote and verify it against its manifest.
verify=$(tool 'set -e
  RESTIC_REPOSITORY="$RESTIC_REMOTE_REPOSITORY" restic restore latest --tag silmer --target /tmp/restore >/dev/null 2>&1
  node /app/verify-snapshot.mjs /tmp/restore/state/work/current /tmp/restore/state/mirror' 2>/dev/null || true)
result=$(printf '%s' "$verify" | sed -n 's/.*"result":"\([A-Z]*\)".*/\1/p')
if [ "$result" = "PASS" ]; then pass 'restored snapshot matches manifest (sha256)'; else fail 'restored snapshot matches manifest (sha256)'; fi

ledger_object=$(printf '%s' "$verify" | sed -n 's/.*"object":\([0-9]*\).*/\1/p')
ledger_order=$(printf '%s' "$verify" | sed -n 's/.*"order_file":\([0-9]*\).*/\1/p')
if [ "${ledger_object:-0}" -ge 1 ]; then pass 'ledger has object deletion'; else fail 'ledger has object deletion'; fi
if [ "${ledger_order:-0}" -ge 1 ]; then pass 'ledger has order_file deletion'; else fail 'ledger has order_file deletion'; fi

restored_deleted=$(tool "RESTIC_REPOSITORY=\"\$RESTIC_REMOTE_REPOSITORY\" restic ls latest --tag silmer 2>/dev/null | grep -c '/$DELETED_KEY\$' || true" 2>/dev/null || echo 'error')
if [ "$restored_deleted" = "0" ]; then pass 'deleted object absent from latest mirror'; else fail 'deleted object absent from latest mirror'; fi

# Append-only: the agent credential must not be able to remove snapshots.
if tool 'RESTIC_REPOSITORY="$RESTIC_REMOTE_REPOSITORY" restic forget --keep-last 1 --prune >/dev/null 2>&1' >/dev/null 2>&1; then
  fail 'append-only remote refuses forget'
else
  pass 'append-only remote refuses forget'
fi
snapshots=$(count_remote_snapshots)
if [ "$snapshots" = "2" ]; then pass 'remote still holds 2 snapshots after forget attempt'; else fail "remote still holds 2 snapshots after forget attempt (got $snapshots)"; fi

# --- cycle 3: one bucket fails, the rest is still saved ------------------------
set +e
compose run --rm --no-deps -T \
  -e BACKUP_BUCKETS=crm-silmer-arquivos,crm-silmer-chat-e2e,crm-silmer-ausente-e2e \
  agent >"$WORK/cycle3.log" 2>/dev/null
cycle3_exit=$?
set -e
if [ "$cycle3_exit" = "2" ]; then pass 'cycle 3 with a missing bucket exits 2'; else fail "cycle 3 with a missing bucket exits 2 (got $cycle3_exit)"; fi
if grep -q '"code":"BUCKET_SYNC_FAILED:crm-silmer-ausente-e2e","exitStatus":[0-9]*,"failedToStart":false,"reason":"NO_SUCH_BUCKET"' "$WORK/cycle3.log"; then
  pass 'bucket failure logs a classified reason'
else
  fail 'bucket failure logs a classified reason'
fi
snapshots=$(count_remote_snapshots)
if [ "$snapshots" = "3" ]; then pass 'databases still reach the remote when a bucket fails'; else fail "databases still reach the remote when a bucket fails (got $snapshots)"; fi
verify=$(tool 'set -e
  RESTIC_REPOSITORY="$RESTIC_REMOTE_REPOSITORY" restic restore latest --tag silmer --target /tmp/restore >/dev/null 2>&1
  node /app/verify-snapshot.mjs /tmp/restore/state/work/current /tmp/restore/state/mirror' 2>/dev/null || true)
result=$(printf '%s' "$verify" | sed -n 's/.*"result":"\([A-Z]*\)".*/\1/p')
if [ "$result" = "PASS" ]; then pass 'partial snapshot matches its manifest'; else fail 'partial snapshot matches its manifest'; fi

if [ "$failures" -eq 0 ]; then
  printf 'RESULT PASS\n'
else
  printf 'RESULT FAIL (%s)\n' "$failures"
  exit 1
fi
