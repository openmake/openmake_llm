#!/usr/bin/env bash
# Bash fallback for host commands that can run before Node is available.
# Keep in sync with packages/config/src/ports.cjs.
omk_valid_web_port() {
    local value
    value="$(printf '%s' "${1:-}" | sed -E 's/^[[:space:]]+|[[:space:]]+$//g; s/^0+//')"
    [[ "$value" =~ ^[0-9]{1,5}$ && "$value" -le 65535 ]] || return 1
    printf '%s' "$value"
}

omk_resolve_web_port() {
    omk_valid_web_port "${1:-}" && return 0
    local url pattern='^[Hh][Tt][Tt][Pp][Ss]?://[^/?#]*:([0-9]+)([/?#]|$)'
    url="$(printf '%s' "${2:-}" | sed -E 's/^[[:space:]]+|[[:space:]]+$//g')"
    if [[ "$url" =~ $pattern ]] && omk_valid_web_port "${BASH_REMATCH[1]}"; then
        return 0
    fi
    printf '%s' "${3:-3000}"
}
