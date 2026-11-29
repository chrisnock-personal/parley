#!/usr/bin/env bash
# Create the internal CA and server certificate for Parley's SIP/TLS listener
# (issue #35). Nothing here is committed: point SIP_TLS_DIR in .env at OUT_DIR.
set -euo pipefail

OUT_DIR=${1:-./certs/sip}
IP=${RTPENGINE_PUBLIC_IP:-${SIP_TLS_IP:-}}
DNS=${SIP_TLS_DNS:-parley.local}
DAYS=${SIP_TLS_DAYS:-3650}

if [ -z "$IP" ]; then
  echo "Usage: RTPENGINE_PUBLIC_IP=<host LAN IP> $0 [output-dir]" >&2
  echo "       (or set SIP_TLS_IP)" >&2
  exit 1
fi

mkdir -p "$OUT_DIR"
umask 077

# One CA per installation. Its certificate is handed to SIP phones so they
# can validate the listener; ca.key must stay on this host, never in an image.
if [ ! -f "$OUT_DIR/ca.key" ]; then
  openssl genrsa -out "$OUT_DIR/ca.key" 2048
  openssl req -x509 -new -nodes -key "$OUT_DIR/ca.key" -sha256 -days "$DAYS" \
    -subj '/CN=Parley Internal SIP CA' -out "$OUT_DIR/ca.pem"
fi

openssl genrsa -out "$OUT_DIR/key.pem" 2048
ext_file=$(mktemp)
trap 'rm -f "$ext_file"' EXIT
{
  echo 'basicConstraints=CA:FALSE'
  echo 'keyUsage= digitalSignature, keyEncipherment'
  echo 'extendedKeyUsage= serverAuth'
  echo "subjectAltName=DNS:${DNS},IP:${IP}"
} > "$ext_file"
openssl req -new -key "$OUT_DIR/key.pem" -out "$OUT_DIR/server.csr" -subj "/CN=${DNS}"
openssl x509 -req -in "$OUT_DIR/server.csr" \
  -CA "$OUT_DIR/ca.pem" -CAkey "$OUT_DIR/ca.key" -CAcreateserial \
  -out "$OUT_DIR/cert.pem" -days "$DAYS" -sha256 -extfile "$ext_file"
rm -f "$OUT_DIR/server.csr"

chmod 600 "$OUT_DIR/key.pem" "$OUT_DIR/ca.key"
chmod 644 "$OUT_DIR/cert.pem" "$OUT_DIR/ca.pem"
echo "Wrote SIP TLS cert/key/CA to $OUT_DIR (valid $DAYS days)."
echo "Trust $OUT_DIR/ca.pem on each SIP/TLS phone, and set SIP_TLS_DIR=$OUT_DIR in .env."
