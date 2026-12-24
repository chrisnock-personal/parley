// Checks a SIP(S) URI can be called (#105). No config or database imports, so
// tests can load it on a clean runner.

// Host labels may contain underscores (container names such as srs_host).
const SIP_HOST_NAME = /^[A-Za-z0-9_]([A-Za-z0-9_-]*[A-Za-z0-9_])?(\.[A-Za-z0-9_]([A-Za-z0-9_-]*[A-Za-z0-9_])?)*$/;
const SIP_IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const SIP_IPV6 = /^\[[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]*\]$/;

/** True when a SIP(S) URI has a host that can be called: a host name, IPv4 or
 * bracketed IPv6, and an optional port from 1 to 65535. Parameters after ";"
 * are not checked. */
export function isCallableSipUri(uri: string): boolean {
  const m = /^sips?:(?:[^\s<>@;:\[\]]+@)?(\[[^\]\s<>]*\]|[^\s<>@;:\[\]]+)(?::(\d{1,5}))?(;[^\s<>]*)?$/i.exec(uri);
  if (!m) return false;
  const [, host, port] = m;
  if (port !== undefined && (Number(port) < 1 || Number(port) > 65535)) return false;
  if (host.startsWith('[')) return SIP_IPV6.test(host);
  if (SIP_IPV4.test(host)) return host.split('.').every(o => Number(o) <= 255);
  return SIP_HOST_NAME.test(host);
}
