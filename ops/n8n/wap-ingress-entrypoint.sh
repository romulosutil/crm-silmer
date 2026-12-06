#!/bin/sh
set -eu

# Keep the pinned image's hook configuration, including n8n's _FILE fallback.
hooks="${EXTERNAL_HOOK_FILES-}"
if [ "${EXTERNAL_HOOK_FILES+x}" != x ] && [ -n "${EXTERNAL_HOOK_FILES_FILE-}" ]; then
  hooks="$(cat "$EXTERNAL_HOOK_FILES_FILE")"
fi
separator="${EXTERNAL_HOOK_FILES_SEPARATOR-}"
if [ "${EXTERNAL_HOOK_FILES_SEPARATOR+x}" != x ] && [ -n "${EXTERNAL_HOOK_FILES_SEPARATOR_FILE-}" ]; then
  separator="$(cat "$EXTERNAL_HOOK_FILES_SEPARATOR_FILE")"
fi

# n8n strips surrounding whitespace and quotes before splitting the list.
normalize() {
  printf '%s' "$1" | sed -e 's/^[[:space:]]*//; s/[[:space:]]*$//' -e 's/^"\(.*\)"$/\1/; s/^'"'"'\(.*\)'"'"'$/\1/'
}
hooks="$(normalize "$hooks")"
separator="$(normalize "$separator")"
separator="${separator:-:}"
hook=/opt/silmer/wap-workflow-hooks.cjs
case "$separator$hooks$separator" in
  *"$separator$hook$separator"*) ;;
  *) hooks="${hooks:+$hooks$separator}$hook" ;;
esac
export EXTERNAL_HOOK_FILES="$hooks" EXTERNAL_HOOK_FILES_SEPARATOR="$separator"

exec /docker-entrypoint.sh "$@"
