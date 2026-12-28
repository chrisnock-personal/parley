#!/bin/sh
# Checks the nginx config that entrypoint.sh renders: the /ws upstream follows
# PBX_HOST, and a bad value is refused. Needs no nginx and no container.
set -u

here=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=../render-nginx.sh
. "$here/render-nginx.sh"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
failures=0
check() {
  if "$@"; then
    echo "ok - $*"
  else
    echo "not ok - $*" >&2
    failures=$((failures + 1))
  fi
}

# Renders the real template with the given PBX_HOST into $tmp/default.conf
render() {
  PBX_HOST=$1
  HTTPS_PORT=8445
  RESOLVER=127.0.0.11
  BACKEND_HOST=controller-backend
  CONTROL_HTTP_FLAG=0
  render_nginx_conf "$here/nginx.conf" "$tmp/default.conf"
}

# Both /ws locations (plain HTTP and TLS server blocks) must use the upstream
ws_upstream_is() {
  [ "$(grep -c "proxy_pass http://$1:8188;" "$tmp/default.conf")" -eq 2 ]
}
no_placeholders_left() {
  ! grep -q '__[A-Z_]*__' "$tmp/default.conf"
}
refuses() {
  ! render "$1" 2>/dev/null
}

# Default: the same address as before (RTPENGINE_PUBLIC_IP, passed in as PBX_HOST)
render 192.0.2.10 && check ws_upstream_is 192.0.2.10
render 192.0.2.10 && check no_placeholders_left

# Override: any host name or address can be used for the upstream
render host.containers.internal && check ws_upstream_is host.containers.internal
render host.containers.internal && check no_placeholders_left
render 198.51.100.7 && check ws_upstream_is 198.51.100.7

# Values that would change the config's structure are refused
check refuses ""
check refuses "a;b"
check refuses "host/evil"
check refuses "host name"

# Compose passes PBX_UPSTREAM_HOST through with RTPENGINE_PUBLIC_IP as the fallback
compose="$here/../../docker-compose.yml"
check grep -q 'PBX_HOST: *\${PBX_UPSTREAM_HOST:-\${RTPENGINE_PUBLIC_IP:' "$compose"

if [ "$failures" -gt 0 ]; then
  echo "$failures check(s) failed" >&2
  exit 1
fi
echo "all checks passed"
