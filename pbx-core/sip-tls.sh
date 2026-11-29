# Optional SIP/TLS contact for drachtio (issue #35).
#
# Sourced by entrypoint.sh and by test/sip-tls.test.sh so the "off by default"
# policy has one implementation. When SIP_TLS is not explicitly enabled this
# script does not look at, require or validate any certificate file: an
# existing installation starts exactly as it did before #35.

# SIP_TLS accepts on/true/1/yes; anything else (including unset) means off.
sip_tls_enabled() {
  case "${SIP_TLS:-off}" in
    on|ON|On|true|TRUE|True|1|yes|YES|Yes) return 0 ;;
    *) return 1 ;;
  esac
}

# Populates SIP_TLS_ARGS (a bash array) with the extra drachtio CLI flags.
# Returns 1 with a clear message if TLS was enabled but the files are unusable.
sip_tls_args() {
  SIP_TLS_ARGS=()
  if ! sip_tls_enabled; then
    return 0
  fi

  local cert="${SIP_TLS_CERT_FILE:-/etc/parley/sip-tls/cert.pem}"
  local key="${SIP_TLS_KEY_FILE:-/etc/parley/sip-tls/key.pem}"
  local chain="${SIP_TLS_CHAIN_FILE:-}"
  local port="${SIP_TLS_PORT:-5061}"

  if [ ! -r "$cert" ]; then
    echo "FATAL: SIP_TLS=on but the server certificate is not readable: $cert" >&2
    return 1
  fi
  if [ ! -r "$key" ]; then
    echo "FATAL: SIP_TLS=on but the private key is not readable: $key" >&2
    return 1
  fi
  if [ -n "$chain" ] && [ ! -r "$chain" ]; then
    echo "FATAL: SIP_TLS=on but the CA chain is not readable: $chain" >&2
    return 1
  fi

  SIP_TLS_ARGS=(--contact "sips:*:${port};transport=tls" \
                --key-file "$key" --cert-file "$cert" \
                --min-tls-version 1.2)
  if [ -n "$chain" ]; then
    SIP_TLS_ARGS+=(--chain-file "$chain")
  fi
}
