#!/usr/bin/env bash
# Create the internal CA and server certificate for Parley's SIP/TLS listener
# (issue #35). Nothing secret here is committed: the mounted directory gets
# only cert.pem, key.pem and ca.pem; ca.key stays in a separate host directory.
set -euo pipefail

OUT_DIR=${1:-./certs/sip}          # mounted read-only into pbx-core
CA_DIR=${SIP_TLS_CA_DIR:-./certs/sip-ca}   # never mounted, on the host only
IP=${RTPENGINE_PUBLIC_IP:-${SIP_TLS_IP:-}}
DNS=${SIP_TLS_DNS:-parley.local}
DAYS=${SIP_TLS_DAYS:-3650}

if [ -z "$IP" ]; then
  echo "Usage: RTPENGINE_PUBLIC_IP=<host LAN IP> $0 [output-dir]" >&2
  echo "       (or set SIP_TLS_IP; SIP_TLS_CA_DIR overrides $CA_DIR)" >&2
  exit 1
fi

mkdir -p "$OUT_DIR" "$CA_DIR"
umask 077

# An older run of this script may have left the CA key beside the server
# certificate. Refuse to overwrite it: the operator must move it into CA_DIR
# (and take it out of the mounted directory) before regenerating.
if [ -f "$OUT_DIR/ca.key" ]; then
  echo "FATAL: CA private key found in the mounted directory: $OUT_DIR/ca.key" >&2
  echo "Move it to $CA_DIR/ca.key and remove it from $OUT_DIR first." >&2
  exit 1
fi

# One CA per installation. Its certificate is handed to SIP phones so they
# can validate the listener; ca.key must stay on this host, never in an image.
if [ ! -f "$CA_DIR/ca.key" ]; then
  openssl genrsa -out "$CA_DIR/ca.key" 2048
fi
if [ ! -f "$CA_DIR/ca.pem" ]; then
  openssl req -x509 -new -nodes -key "$CA_DIR/ca.key" -sha256 -days "$DAYS" \
    -subj '/CN=Parley Internal SIP CA' -out "$CA_DIR/ca.pem"
fi
# The CA certificate is public and is what phones trust; keep a copy in the
# mounted directory for them and for the optional drachtio chain file.
cp "$CA_DIR/ca.pem" "$OUT_DIR/ca.pem"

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
  -CA "$CA_DIR/ca.pem" -CAkey "$CA_DIR/ca.key" -CAcreateserial \
  -out "$OUT_DIR/cert.pem" -days "$DAYS" -sha256 -extfile "$ext_file"
rm -f "$OUT_DIR/server.csr"

chmod 600 "$OUT_DIR/key.pem" "$CA_DIR/ca.key"
chmod 644 "$OUT_DIR/cert.pem" "$OUT_DIR/ca.pem"
echo "Wrote SIP TLS cert/key/CA to $OUT_DIR (valid $DAYS days)."
echo "The CA private key stays in $CA_DIR/ca.key, outside the mounted directory."
echo "Trust $OUT_DIR/ca.pem on each SIP/TLS phone, and set SIP_TLS_DIR=$OUT_DIR in .env."
