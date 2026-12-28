#!/usr/bin/env bash
# Make the certificate for Parley's internal HTTPS (issue #35): pbx-core and
# the transcriber's /status, /talking and /poke, and the log-reader service.
# One self-signed certificate covers every name callers use, and it is also
# the CA file (ca.pem) that NODE_EXTRA_CA_CERTS points at, so no separate CA
# key exists. Nothing is switched on by this script: TLS starts only when
# the variables in .env are set (see README, "Internal APIs over TLS").
set -euo pipefail

OUT_DIR=${1:-./certs/internal}      # mounted read-only at /etc/parley/internal-tls
IP=${RTPENGINE_PUBLIC_IP:-${INTERNAL_TLS_IP:-}}
DAYS=${INTERNAL_TLS_DAYS:-3650}

if [ -z "$IP" ]; then
  echo "Usage: RTPENGINE_PUBLIC_IP=<this host's LAN IP> $0 [output-dir]" >&2
  echo "       (or set INTERNAL_TLS_IP; INTERNAL_TLS_DAYS sets the lifetime, default 3650)" >&2
  exit 1
fi

mkdir -p "$OUT_DIR"
umask 077

if [ -f "$OUT_DIR/key.pem" ] && [ "${FORCE:-0}" != "1" ]; then
  echo "Refusing to replace $OUT_DIR/key.pem. Run with FORCE=1 to make a new certificate;" >&2
  echo "then restart every service that uses it (each reads it only at start-up)." >&2
  exit 1
fi

openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
  -keyout "$OUT_DIR/key.pem" -out "$OUT_DIR/cert.pem" -days "$DAYS" \
  -subj '/CN=parley-internal' \
  -addext 'basicConstraints=critical,CA:TRUE' \
  -addext 'keyUsage=critical,digitalSignature,keyEncipherment,keyCertSign' \
  -addext 'extendedKeyUsage=serverAuth' \
  -addext "subjectAltName=DNS:log-reader,DNS:parley-internal,IP:127.0.0.1,IP:${IP}"
cp "$OUT_DIR/cert.pem" "$OUT_DIR/ca.pem"

# Key stays private to its owner. Keep the owner matching the container user
# (README, "Internal APIs over TLS"); an unreadable key stops the service.
chmod 600 "$OUT_DIR/key.pem"
chmod 644 "$OUT_DIR/cert.pem" "$OUT_DIR/ca.pem"

echo "Wrote $OUT_DIR/cert.pem, key.pem (mode 600) and ca.pem for: log-reader, parley-internal, 127.0.0.1, $IP"
