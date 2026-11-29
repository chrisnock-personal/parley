#!/usr/bin/env bash
# Smoke test for the opt-in SIP/TLS decision (#35). No drachtio, no real certs:
# sip-tls.sh is the same code entrypoint.sh sources before starting drachtio.
set -euo pipefail

source "$(dirname "$0")/../sip-tls.sh"

failures=0
check() {
  if "$@"; then
    echo "ok - $*"
  else
    echo "not ok - $*" >&2
    failures=$((failures + 1))
  fi
}

contains_arg() {
  local wanted=$1 arg
  for arg in "${SIP_TLS_ARGS[@]}"; do
    [ "$arg" = "$wanted" ] && return 0
  done
  return 1
}

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
touch "$tmp/cert.pem" "$tmp/key.pem" "$tmp/ca.pem"

# Default / explicit off: no cert is read, no TLS flags are emitted.
unset SIP_TLS SIP_TLS_CERT_FILE SIP_TLS_KEY_FILE SIP_TLS_CHAIN_FILE SIP_TLS_PORT
check sip_tls_args
check test "${#SIP_TLS_ARGS[@]}" -eq 0
for value in off false 0 no ''; do
  SIP_TLS="$value"
  check sip_tls_args
  check test "${#SIP_TLS_ARGS[@]}" -eq 0
done

# Enabled: the TLS contact, cert/key, TLS floor and optional chain are added.
SIP_TLS=on
SIP_TLS_PORT=5061
SIP_TLS_CERT_FILE="$tmp/cert.pem"
SIP_TLS_KEY_FILE="$tmp/key.pem"
SIP_TLS_CHAIN_FILE="$tmp/ca.pem"
check sip_tls_args
check test "${#SIP_TLS_ARGS[@]}" -eq 10
check contains_arg 'sips:*:5061;transport=tls'
check contains_arg '--key-file'
check contains_arg '--cert-file'
check contains_arg '--chain-file'
check contains_arg '--min-tls-version'
check contains_arg '1.2'
check contains_arg "$tmp/key.pem"
check contains_arg "$tmp/cert.pem"
check contains_arg "$tmp/ca.pem"

# No chain configured: the flag is omitted.
unset SIP_TLS_CHAIN_FILE
check sip_tls_args
check test "${#SIP_TLS_ARGS[@]}" -eq 8
if contains_arg '--chain-file'; then
  echo "not ok - chain flag omitted when SIP_TLS_CHAIN_FILE is unset" >&2
  failures=$((failures + 1))
fi

# Enabled but unreadable files: hard failure, not a silent non-TLS start.
SIP_TLS_CERT_FILE="$tmp/missing.pem"
if sip_tls_args >/dev/null 2>&1; then
  echo "not ok - missing certificate fails when SIP_TLS=on" >&2
  failures=$((failures + 1))
else
  echo 'ok - missing certificate fails when SIP_TLS=on'
fi

# A fresh checkout must have the compose default bind source, or podman
# refuses to create pbx-core even with SIP/TLS off (#63 re-review).
repo_root=$(cd "$(dirname "$0")/../.." && pwd)
default_dir=$(sed -n 's/.*\${SIP_TLS_DIR:-\([^}]*\)}.*/\1/p' "$repo_root/docker-compose.yml" | head -n 1)
check test -n "$default_dir"
check test -d "$repo_root/$default_dir"
check test -f "$repo_root/$default_dir/.gitkeep"
if grep -Fq 'SIP_TLS_CHAIN_FILE: ${SIP_TLS_CHAIN_FILE:-}' "$repo_root/docker-compose.yml"; then
  echo 'ok - SIP_TLS_CHAIN_FILE passes through as optional'
else
  echo 'not ok - SIP_TLS_CHAIN_FILE is hard-coded in compose' >&2
  failures=$((failures + 1))
fi

# The CA private key stays outside the directory mounted into pbx-core.
cert_out="$tmp/sip"
ca_out="$tmp/sip-ca"
if RTPENGINE_PUBLIC_IP=127.0.0.1 SIP_TLS_CA_DIR="$ca_out" \
    bash "$repo_root/scripts/generate-sip-tls-cert.sh" "$cert_out" >/dev/null 2>&1; then
  check test -f "$ca_out/ca.key"
  check test -f "$cert_out/ca.pem"
  check test ! -e "$cert_out/ca.key"
else
  echo 'not ok - the SIP/TLS certificate script failed' >&2
  failures=$((failures + 1))
fi

if [ "$failures" -ne 0 ]; then
  echo "$failures SIP/TLS smoke check(s) failed" >&2
  exit 1
fi
echo "SIP/TLS smoke checks passed"
