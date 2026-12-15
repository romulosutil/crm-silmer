#!/usr/bin/env bash
# Functions only. Docker calls are supplied by run.sh, with an explicit socket.
backup_native_remaining_count() {
  local ids count=0 id
  if ! ids="$(docker_local "$@")"; then
    printf 'null'
    return 1
  fi
  if [[ -n "$ids" ]]; then
    while IFS= read -r id; do
      [[ -z "$id" ]] || count=$((count + 1))
    done <<<"$ids"
  fi
  printf '%s' "$count"
}

backup_native_cleanup_resources() {
  local owner="$1" lab="$2" pg="$3" network="$4" image="$5" output="$6"
  local result=0 name containers networks volumes
  for name in "$lab" "$pg"; do
    if [[ "$(docker_local container inspect --format '{{ index .Config.Labels "silmer.owner" }}' "$name" 2>/dev/null)" == "$owner" ]]; then
      docker_local rm --force --volumes "$name" >/dev/null 2>&1 || result=1
    fi
  done
  if [[ "$(docker_local network inspect --format '{{ index .Labels "silmer.owner" }}' "$network" 2>/dev/null)" == "$owner" ]]; then
    docker_local network rm "$network" >/dev/null 2>&1 || result=1
  fi
  if [[ "$(docker_local image inspect --format '{{ index .Config.Labels "silmer.owner" }}' "$image" 2>/dev/null)" == "$owner" ]]; then
    docker_local image rm "$image" >/dev/null 2>&1 || result=1
  fi
  # Failed reads are unknown, never a zero count. Keep removal failures even
  # if a subsequent read reports that another actor has removed the resource.
  containers="$(backup_native_remaining_count ps --all --quiet --filter "label=silmer.owner=$owner")" || result=1
  networks="$(backup_native_remaining_count network ls --quiet --filter "label=silmer.owner=$owner")" || result=1
  volumes="$(backup_native_remaining_count volume ls --quiet --filter "label=silmer.owner=$owner")" || result=1
  printf '{"containers":%s,"networks":%s,"volumes":%s}\n' "$containers" "$networks" "$volumes" >"$output" || result=1
  [[ "$containers" == 0 && "$networks" == 0 && "$volumes" == 0 ]] || result=1
  return "$result"
}
