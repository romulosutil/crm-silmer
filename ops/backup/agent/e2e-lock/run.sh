#!/usr/bin/env bash
# OPS-BACKUP-LOCK-01: local, synthetic native-FD regression. No VPS or secrets.
set -euo pipefail
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
AGENT_CONTEXT="$(cd "$SCRIPT_DIR/.." && pwd)"
source "$SCRIPT_DIR/cleanup.sh"
EVIDENCE_DIR=""
IMAGE_ARCHIVE=""
ISOLATED_LOCAL=false
while (($#)); do
  case "$1" in
    --isolated-local) ISOLATED_LOCAL=true; shift ;;
    --context) AGENT_CONTEXT="$2"; shift 2 ;;
    --output) EVIDENCE_DIR="$2"; shift 2 ;;
    --export-image) IMAGE_ARCHIVE="$2"; shift 2 ;;
    *) echo 'LAB_INVALID_ARGUMENT' >&2; exit 2 ;;
  esac
done
[[ "$ISOLATED_LOCAL" == true ]] || { echo 'LAB_EXPLICIT_LOCAL_REQUIRED' >&2; exit 2; }
[[ "$(uname -s)" == Linux && -S /var/run/docker.sock ]] || { echo 'LAB_LINUX_LOCAL_SOCKET_REQUIRED' >&2; exit 2; }
for dependency in docker python3 timeout hostname; do command -v "$dependency" >/dev/null || { echo 'LAB_DEPENDENCY_MISSING' >&2; exit 2; }; done
docker_local() { timeout 30 docker --host unix:///var/run/docker.sock "$@"; }
[[ "$(docker_local info --format '{{.Name}}')" == "$(hostname)" ]] || { echo 'LAB_DAEMON_HOST_IDENTITY_MISMATCH' >&2; exit 2; }
[[ "$(docker_local info --format '{{.OSType}}')" == linux ]] || { echo 'LAB_DAEMON_NOT_LINUX' >&2; exit 2; }
[[ -f "$AGENT_CONTEXT/Dockerfile" && -f "$AGENT_CONTEXT/src/cycle-lock.mjs" ]] || { echo 'LAB_AGENT_CONTEXT_INVALID' >&2; exit 2; }
AGENT_CONTEXT="$(cd "$AGENT_CONTEXT" && pwd)"
RUN_DIR="$(mktemp -d /tmp/silmer-native-fd-XXXXXXXX)"
RUN_TOKEN="$(basename "$RUN_DIR" | tr '[:upper:]' '[:lower:]')"
[[ -n "$EVIDENCE_DIR" ]] || EVIDENCE_DIR="$RUN_DIR/evidence"
mkdir -p "$EVIDENCE_DIR"
EVIDENCE_DIR="$(cd "$EVIDENCE_DIR" && pwd)"
NETWORK="${RUN_TOKEN}-network-qa-lock"
PG_CONTAINER="${RUN_TOKEN}-postgres-qa-lock"
LAB_CONTAINER="${RUN_TOKEN}-native-qa-lock"
LAB_IMAGE="silmer-backup-agent:${RUN_TOKEN}-qa-lock"
PG_IMAGE='postgres@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73'
cleanup() {
  local result=$?
  trap - EXIT INT TERM
  set +e
  backup_native_cleanup_resources "$RUN_TOKEN" "$LAB_CONTAINER" "$PG_CONTAINER" "$NETWORK" "$LAB_IMAGE" "$EVIDENCE_DIR/cleanup.json" || result=1
  rm -f -- "$RUN_DIR/build-image.txt" "$RUN_DIR/exit-code.txt"
  rmdir -- "$RUN_DIR" 2>/dev/null || true
  printf 'LAB_EXIT %s evidence=%s\n' "$result" "$EVIDENCE_DIR"
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
# Existing Dockerfile pins and checksums are used without build-arg overrides.
# timeout needs an executable; use Docker with the socket explicit here as well.
timeout 600 docker --host unix:///var/run/docker.sock build --quiet --force-rm \
  --label silmer.task=OPS-BACKUP-LOCK-01 --label "silmer.owner=$RUN_TOKEN" \
  --tag "$LAB_IMAGE" --file "$AGENT_CONTEXT/Dockerfile" "$AGENT_CONTEXT" >"$RUN_DIR/build-image.txt"
IMAGE_ID="$(docker_local image inspect "$LAB_IMAGE" --format '{{.Id}}')"
if [[ -n "$IMAGE_ARCHIVE" ]]; then
  [[ ! -e "$IMAGE_ARCHIVE" && ! -L "$IMAGE_ARCHIVE" ]] || { echo 'LAB_IMAGE_ARCHIVE_ALREADY_EXISTS' >&2; exit 2; }
  docker_local image save --output "$IMAGE_ARCHIVE" "$LAB_IMAGE"
fi
python3 - "$AGENT_CONTEXT" "$IMAGE_ID" "$PG_IMAGE" "$EVIDENCE_DIR/manifest.json" <<'PY'
import sys,pathlib,hashlib,json,datetime
context,image_id,postgres,output=sys.argv[1:]
root=pathlib.Path(context)
paths=[root/'Dockerfile',*sorted((root/'src').glob('*.mjs')),*sorted((root/'src').glob('*.sh'))]
manifest={'schemaVersion':1,'task':'OPS-BACKUP-LOCK-01','observedAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),'localDaemonIdentityMatched':True,'backupImageId':image_id,'postgresImage':postgres,'sources':{str(p.relative_to(root)):hashlib.sha256(p.read_bytes()).hexdigest() for p in paths},'scope':'synthetic-native-fd-only','provesRestore':False,'provesAlertDelivery':False}
pathlib.Path(output).write_text(json.dumps(manifest,indent=2)+'\n')
PY
docker_local network create --internal --label silmer.task=OPS-BACKUP-LOCK-01 --label "silmer.owner=$RUN_TOKEN" "$NETWORK" >/dev/null
docker_local run --detach --name "$PG_CONTAINER" --label silmer.task=OPS-BACKUP-LOCK-01 --label "silmer.owner=$RUN_TOKEN" \
  --network "$NETWORK" --cap-drop ALL --security-opt no-new-privileges --memory 256m --cpus 0.5 \
  --tmpfs /var/lib/postgresql/data:uid=70,gid=70,mode=0700 --tmpfs /var/run/postgresql:uid=70,gid=70,mode=0770 \
  --user postgres --env POSTGRES_HOST_AUTH_METHOD=trust --env POSTGRES_DB=qa_lock "$PG_IMAGE" >/dev/null
docker_local run --detach --name "$LAB_CONTAINER" --label silmer.task=OPS-BACKUP-LOCK-01 --label "silmer.owner=$RUN_TOKEN" \
  --network "$NETWORK" --read-only --cap-drop ALL --security-opt no-new-privileges --memory 768m --cpus 1 \
  --tmpfs /work:size=256m,mode=0700 --tmpfs /tmp:size=64m,mode=1777 --tmpfs /state:size=1m,mode=0700 \
  --mount "type=bind,source=$SCRIPT_DIR/native-fd-lab.mjs,target=/lab.mjs,readonly" \
  --entrypoint node "$LAB_IMAGE" /lab.mjs "$PG_CONTAINER" >/dev/null
if ! timeout 90 docker --host unix:///var/run/docker.sock wait "$LAB_CONTAINER" >"$RUN_DIR/exit-code.txt"; then
  docker_local logs "$LAB_CONTAINER" >"$EVIDENCE_DIR/native-results.jsonl" 2>&1 || true
  echo 'LAB_NATIVE_TIMEOUT' >&2
  exit 1
fi
docker_local logs "$LAB_CONTAINER" >"$EVIDENCE_DIR/native-results.jsonl" 2>&1
[[ "$(cat "$RUN_DIR/exit-code.txt")" == 0 ]] || { echo 'LAB_NATIVE_FAILED' >&2; exit 1; }
python3 - "$EVIDENCE_DIR/native-results.jsonl" "$EVIDENCE_DIR/manifest.json" <<'PY'
import json,sys
rows=[json.loads(x) for x in open(sys.argv[1]) if x.strip()]
manifest=json.load(open(sys.argv[2]))
actual=[x['sha256'] for x in rows if x.get('event')=='sources']
assert len(actual)==1 and actual[0]=={k:v for k,v in manifest['sources'].items() if k.startswith('src/')}
cases=[x for x in rows if x.get('event')=='case']
assert len(cases)==6 and {x['tool'] for x in cases}=={'pg_dump','pg_restore','psql','restic','rclone','tar'}
assert all(x.get('pass') is True for x in cases)
assert rows[-1]=={'event':'result','passed':6,'total':6}
print('NATIVE_FD_PASS 6/6')
PY
