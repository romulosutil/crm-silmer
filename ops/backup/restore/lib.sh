# INT-3 / T07.3 — funções comuns dos scripts de restore (source, não execute).
# Requer: KIT_DIR, TIMINGS, NODE_BIN definidos pelo script que faz source.

fail() {
  printf 'RESTORE_FAILED code=%s\n' "$1" >&2
  exit 1
}

kit() {
  "$NODE_BIN" "$KIT_DIR/kit-cli.mjs" "$@"
}

# step <nome> <comando...>
# Roda o comando num subshell com `set -e` efetivo (fora de contexto `if`),
# grava início/fim em timings.json e aborta o script na primeira falha.
step() {
  local name="$1"
  shift
  kit timing "$TIMINGS" start "$name"
  printf 'STEP_START %s\n' "$name"
  local rc
  set +e
  (
    set -euo pipefail
    "$@"
  )
  rc=$?
  set -e
  if [[ "$rc" -eq 0 ]]; then
    kit timing "$TIMINGS" end "$name" ok
    printf 'STEP_OK %s\n' "$name"
  else
    kit timing "$TIMINGS" end "$name" failed
    printf 'STEP_FAILED %s exit=%s\n' "$name" "$rc" >&2
    exit 1
  fi
}
