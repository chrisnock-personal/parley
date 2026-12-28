#!/bin/sh
# Renders nginx's config from its template. Sourced by entrypoint.sh, and by
# test/render-nginx.test.sh so the rendered config can be checked without
# starting nginx. Expects these variables to be set by the caller:
#   PBX_HOST, HTTPS_PORT, RESOLVER, BACKEND_HOST, CONTROL_HTTP_FLAG

# PBX_HOST is the address of pbx-core's WebSocket listener, which runs on the
# host network. It is a host name or an IPv4 address. Anything else (a slash,
# a semicolon, a space) would change the structure of the nginx config, so
# refuse it instead of rendering it.
valid_pbx_host() {
  case "$1" in
    ""|*[!A-Za-z0-9.-]*) return 1 ;;
    *) return 0 ;;
  esac
}

# render_nginx_conf TEMPLATE OUTPUT
render_nginx_conf() {
  if ! valid_pbx_host "$PBX_HOST"; then
    echo "PBX_HOST must be a host name or an IPv4 address, got: '$PBX_HOST'" >&2
    return 1
  fi
  sed -e "s/__PBX_HOST__/${PBX_HOST}/g" -e "s/__HTTPS_PORT__/${HTTPS_PORT}/g" \
    -e "s/__RESOLVER__/${RESOLVER}/g" -e "s/__BACKEND_HOST__/${BACKEND_HOST}/g" \
    -e "s/__CONTROL_PLAIN_HTTP__/${CONTROL_HTTP_FLAG}/g" \
    "$1" > "$2"
}
