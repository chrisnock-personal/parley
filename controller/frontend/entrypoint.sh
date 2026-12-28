#!/bin/sh
# TLS for the console + intercom client, mkcert-style: a small local CA
# (generated once, persisted in the /etc/nginx/tls volume) signs the
# server cert nginx presents. Lab-appropriate: a real domain + Let's Encrypt
# isn't an option for a private/routed LAN deployment with no public DNS.
#
# Why a CA rather than one self-signed cert (2026-10-17): tapping through a
# browser's self-signed-cert warning only trusts the PAGE. WebKit (Safari,
# every iPad/iPhone browser) doesn't extend that exception to WebSocket
# connections, so the client's wss:// SIP line silently never connected
# from an iPad. Installing and trusting a CA fixes page AND wss://, and iOS
# only trusts a server cert that is <= 825 days, has EKU serverAuth, and
# isn't itself a CA, none of which the old single cert met. The CA is
# downloadable at http://<host>:8080/ca.crt (see nginx.conf).
#
# Deliberately NO nameConstraints on the CA. A first version restricted it
# to localhost/127.0.0.1/CERT_SAN_IP (OpenSSL verified that correctly), but
# an iPad with that CA installed AND fully trusted still failed every
# WebSocket handshake with "certificate unknown". Apple's verifier treats
# name constraints differently from OpenSSL (e.g. checking a hostname-like
# CN against them). Trade-off accepted for a lab: ca.key never leaves this
# volume, but anyone holding it could mint certs any trusting device would
# accept for any name -protect the volume accordingly.
set -e

CERT_DIR=/etc/nginx/tls
CA_CERT="$CERT_DIR/ca.pem"
CA_KEY="$CERT_DIR/ca.key"
CA_SCOPE="$CERT_DIR/ca.scope" # the CERT_SAN_IP the CA's name constraints were built for
CERT_FILE="$CERT_DIR/cert.pem"
KEY_FILE="$CERT_DIR/key.pem"
mkdir -p "$CERT_DIR"

# "v2" marks the no-nameConstraints CA, so a volume holding the v1
# (constrained) CA regenerates once.
SCOPE="v2:${CERT_SAN_IP:-none}"
SAN="DNS:localhost,IP:127.0.0.1"
if [ -n "$CERT_SAN_IP" ]; then SAN="$SAN,IP:$CERT_SAN_IP"; fi

# CA: generated once. Regenerated only if missing or if SCOPE changed
# (CERT_SAN_IP, or the CA format version) -either way every device that
# trusted the old one has to re-install /ca.crt. The CN carries the
# creation date so old and new CAs are distinguishable on a device.
if [ ! -f "$CA_CERT" ] || [ ! -f "$CA_KEY" ] || [ "$(cat "$CA_SCOPE" 2>/dev/null)" != "$SCOPE" ]; then
  echo "[entrypoint] Generating local CA (scope: $SCOPE) -devices must (re)install /ca.crt"
  cat > /tmp/ca.cnf <<CNF
[req]
distinguished_name = dn
x509_extensions = ca_ext
prompt = no
[dn]
CN = Parley local CA (${CERT_SAN_IP:-localhost}, $(date +%F))
[ca_ext]
basicConstraints = critical,CA:TRUE,pathlen:0
keyUsage = critical,keyCertSign,cRLSign
subjectKeyIdentifier = hash
CNF
  openssl req -x509 -nodes -newkey rsa:2048 -sha256 -days 3650 \
    -config /tmp/ca.cnf -keyout "$CA_KEY" -out "$CA_CERT"
  chmod 600 "$CA_KEY"
  echo "$SCOPE" > "$CA_SCOPE"
  rm -f "$CERT_FILE" "$KEY_FILE" # force a fresh server cert under the new CA
fi

# Server cert: regenerated if missing, not issued by the current CA (e.g.
# the old pre-CA self-signed cert), missing the current SAN IP, or within
# 30 days of expiry (825-day validity, so this runs every ~2 years).
need_leaf=no
if [ ! -f "$CERT_FILE" ] || [ ! -f "$KEY_FILE" ]; then need_leaf=yes
elif ! openssl verify -CAfile "$CA_CERT" "$CERT_FILE" >/dev/null 2>&1; then need_leaf=yes
elif ! openssl x509 -in "$CERT_FILE" -noout -checkend 2592000 >/dev/null; then need_leaf=yes
elif [ -n "$CERT_SAN_IP" ] && ! openssl x509 -in "$CERT_FILE" -noout -ext subjectAltName | grep -q "IP Address:$CERT_SAN_IP"; then need_leaf=yes
fi
if [ "$need_leaf" = yes ]; then
  echo "[entrypoint] Issuing server cert (SAN: $SAN)"
  cat > /tmp/leaf.cnf <<CNF
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature,keyEncipherment
extendedKeyUsage = serverAuth
subjectAltName = $SAN
authorityKeyIdentifier = keyid
subjectKeyIdentifier = hash
CNF
  openssl req -new -nodes -newkey rsa:2048 -sha256 -subj "/CN=parley" \
    -keyout "$KEY_FILE" -out /tmp/leaf.csr
  openssl x509 -req -in /tmp/leaf.csr -CA "$CA_CERT" -CAkey "$CA_KEY" \
    -set_serial "0x$(openssl rand -hex 16)" -days 825 -sha256 \
    -extfile /tmp/leaf.cnf -out "$CERT_FILE"
  chmod 600 "$KEY_FILE"
  rm -f /tmp/leaf.csr
fi
# Served at /ca.crt by nginx (see nginx.conf) -world-readable copy of the
# PUBLIC cert only; ca.key never leaves the volume.
cp "$CA_CERT" /usr/share/nginx/ca.crt

# nginx.conf's /ws proxy target -pbx-core runs network_mode: host, so it's
# reached at the host's address (see the comment at the top of nginx.conf).
# compose sets PBX_HOST from PBX_UPSTREAM_HOST, which defaults to
# RTPENGINE_PUBLIC_IP. Substituted on every start (from the image's pristine
# copy), so a changed PBX_HOST takes effect on a plain restart.
: "${PBX_HOST:?PBX_HOST must be set -the host's routed/LAN IP, same as RTPENGINE_PUBLIC_IP}"
# HTTPS_PORT is the HOST-side TLS port, for the plain-HTTP server's
# non-localhost redirect of /intercom-client/ (see nginx.conf).
: "${HTTPS_PORT:?HTTPS_PORT must be set -the host port mapped to this container's 443}"
# Issue #8 / review: /api/control/v1/ stays behind the HTTPS redirect unless
# explicitly enabled for a trusted LAN. CONTROL_ALLOW_PLAIN_HTTP=true here AND
# in controller-backend. With it on, a control token crosses the LAN in clear
# text; say so at startup so nobody mistakes this for a safe default.
CONTROL_HTTP_FLAG=0
if [ "${CONTROL_ALLOW_PLAIN_HTTP:-false}" = "true" ]; then
  echo "[control] WARNING: plain HTTP enabled for /api/control/v1/ -trusted LAN only; tokens travel in the clear"
  CONTROL_HTTP_FLAG=1
fi
# nginx re-resolves controller-backend per request (see nginx.conf) through
# the container's own DNS server. nginx's resolver ignores resolv.conf's
# search list, so under podman the name needs its dns.podman domain.
RESOLVER=$(awk '/^nameserver/ { print $2; exit }' /etc/resolv.conf)
case "$RESOLVER" in *:*) RESOLVER="[$RESOLVER]" ;; "") RESOLVER=127.0.0.11 ;; esac
BACKEND_HOST=controller-backend
grep -q '^search.*dns\.podman' /etc/resolv.conf && BACKEND_HOST=controller-backend.dns.podman
# render-nginx.sh (copied next to this script in the image) substitutes the
# placeholders and refuses a PBX_HOST that is not a host name or IPv4 address.
# shellcheck source=render-nginx.sh
. /render-nginx.sh
render_nginx_conf /etc/nginx/default.conf.template /etc/nginx/conf.d/default.conf

# Which certificate nginx serves (#32): an admin's own, uploaded in
# Settings -> HTTPS certificate (the parley-tls-custom volume, read-only
# here), when it's present, currently valid and matches its key; otherwise
# the local CA's. Copied into /etc/nginx/active, which nginx.conf points at.
CUSTOM_DIR=/etc/nginx/tls-custom
ACTIVE_DIR=/etc/nginx/active
mkdir -p "$ACTIVE_DIR"
pubkey_of_cert() { openssl x509 -in "$1" -noout -pubkey 2>/dev/null | openssl sha256 2>/dev/null; }
pubkey_of_key() { openssl pkey -in "$1" -pubout 2>/dev/null | openssl sha256 2>/dev/null; }
pick_cert() {
  if [ -f "$CUSTOM_DIR/cert.pem" ] && [ -f "$CUSTOM_DIR/key.pem" ] \
     && openssl x509 -in "$CUSTOM_DIR/cert.pem" -noout -checkend 0 >/dev/null 2>&1 \
     && [ -n "$(pubkey_of_cert "$CUSTOM_DIR/cert.pem")" ] \
     && [ "$(pubkey_of_cert "$CUSTOM_DIR/cert.pem")" = "$(pubkey_of_key "$CUSTOM_DIR/key.pem")" ]; then
    cp "$CUSTOM_DIR/cert.pem" "$ACTIVE_DIR/cert.pem"; cp "$CUSTOM_DIR/key.pem" "$ACTIVE_DIR/key.pem"
    echo "[tls] serving the uploaded certificate: $(openssl x509 -in "$ACTIVE_DIR/cert.pem" -noout -subject)"
  else
    [ -f "$CUSTOM_DIR/cert.pem" ] && echo "[tls] the uploaded certificate is expired or doesn't match its key; serving the local CA's"
    cp "$CERT_FILE" "$ACTIVE_DIR/cert.pem"; cp "$KEY_FILE" "$ACTIVE_DIR/key.pem"
  fi
  chmod 600 "$ACTIVE_DIR/key.pem"
}
custom_state() { cat "$CUSTOM_DIR/cert.pem" "$CUSTOM_DIR/key.pem" 2>/dev/null | openssl sha256; }
pick_cert

# Watch for an upload (or its removal) and reload nginx when it changes,
# after testing the config. Checked every 10 s; also catches a custom
# certificate expiring (it falls back to the local CA's).
(
  last="$(custom_state)"; last_expired=no
  while sleep 10; do
    now="$(custom_state)"
    expired=no; [ -f "$CUSTOM_DIR/cert.pem" ] && ! openssl x509 -in "$CUSTOM_DIR/cert.pem" -noout -checkend 0 >/dev/null 2>&1 && expired=yes
    if [ "$now" != "$last" ] || [ "$expired" != "$last_expired" ]; then
      last="$now"; last_expired="$expired"
      pick_cert
      if nginx -t >/dev/null 2>&1; then nginx -s reload && echo "[tls] nginx reloaded"; else echo "[tls] nginx -t failed; not reloading"; fi
    fi
  done
) &

exec nginx -g 'daemon off;'
