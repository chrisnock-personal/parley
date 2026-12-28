#!/bin/sh
# Substitutes the intercom SIP profile's bind IP with an explicit,
# operator-configured address (FREESWITCH_BIND_IP) rather than trusting
# FreeSWITCH's own $${local_ip_v4} auto-detection -see the comment in
# sip_profiles/intercom.xml for why (multi-homed host, wrong NIC picked).
set -e
: "${FREESWITCH_BIND_IP:?FREESWITCH_BIND_IP must be set -the host's routed/LAN IP, same as RTPENGINE_PUBLIC_IP}"

sed -i "s/__BIND_IP__/${FREESWITCH_BIND_IP}/g" \
  /usr/local/freeswitch/conf/sip_profiles/intercom.xml \
  /usr/local/freeswitch/conf/autoload_configs/acl.conf.xml

# The event socket (mod_event_socket) listens on 127.0.0.1 only, with a
# password from .env. Letters, digits, '-' and '_' only: the value goes into
# the config file unescaped. The base image's default password is never used.
: "${FREESWITCH_ESL_PASSWORD:?FREESWITCH_ESL_PASSWORD must be set in .env (letters, digits, - or _ only)}"
case "$FREESWITCH_ESL_PASSWORD" in
  *[!A-Za-z0-9_-]*) echo "FREESWITCH_ESL_PASSWORD has characters outside letters, digits, - and _" >&2; exit 1 ;;
esac
sed -i "s/__ESL_PASSWORD__/${FREESWITCH_ESL_PASSWORD}/g" \
  /usr/local/freeswitch/conf/autoload_configs/event_socket.conf.xml

exec /usr/local/freeswitch/bin/freeswitch -nonat -nc -nf
