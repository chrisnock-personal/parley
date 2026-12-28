// src/modelLinks.ts -optional startup check for the speech and summary model
// links (#35). With PARLEY_REQUIRE_ENCRYPTED_MODEL_LINKS=on, a model address
// that is plain http:// to another machine stops startup. Same-machine
// addresses always pass. Off by default, so existing setups do not change.

/** Hosts that stay on this machine (the defaults for WHISPER_URL and OLLAMA_URL). */
const IPV4_LOOPBACK = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

export function isLocalHost(hostname: string): boolean {
  const m = IPV4_LOOPBACK.exec(hostname);
  const loopback = m !== null && m.slice(1).every((octet) => Number(octet) <= 255);
  return loopback || hostname === 'localhost' || hostname === '[::1]'
    || hostname === 'host.containers.internal';
}

/** The address without its user info or path, so a password in the URL is never printed. */
function shownAddress(parsed: URL): string {
  return `${parsed.protocol}//${parsed.host}`;
}

export function requireEncryptedModelLinks(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.PARLEY_REQUIRE_ENCRYPTED_MODEL_LINKS ?? '').trim().toLowerCase();
  if (['', 'off', '0', 'no', 'false'].includes(raw)) return false;
  if (['on', '1', 'yes', 'true'].includes(raw)) return true;
  throw new Error(`PARLEY_REQUIRE_ENCRYPTED_MODEL_LINKS must be on or off, not "${raw}"`);
}

/** The reason to refuse startup for this model address, or null when it is fine. */
export function modelLinkProblem(name: string, url: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (!requireEncryptedModelLinks(env)) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return `${name} is not a valid address`;
  }
  if (parsed.protocol === 'https:') return null;
  if (parsed.protocol === 'http:' && isLocalHost(parsed.hostname)) return null;
  if (parsed.protocol === 'http:') {
    return `${name} is ${shownAddress(parsed)}: plain HTTP to another machine. Use https:// for it, or set PARLEY_REQUIRE_ENCRYPTED_MODEL_LINKS=off.`;
  }
  return `${name} uses ${parsed.protocol} which is not http or https`;
}
