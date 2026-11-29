// Shared-secret check for the internal HTTP surfaces (pbx-core /status, the
// transcriber's /talking and /poke). They bind every interface because they
// run on host networking and controller-backend (bridged) can't reach a
// loopback bind under WSL, so a bearer token keeps them off the LAN.
// Kept in step with transcriber/src/internalAuth.ts (separate deployables).
import { timingSafeEqual } from 'crypto';
import { readFileSync } from 'fs';
import type { IncomingMessage } from 'http';
import type { ServerOptions } from 'https';

export function requiredSecret(name: string, minLength: number): string {
  const v = process.env[name] || '';
  if (!v || v === 'cymru' || v.length < minLength) {
    console.error(`FATAL: ${name} must be set in .env to a random value of at least ${minLength} characters`);
    process.exit(1);
  }
  return v;
}

export function hasBearer(req: IncomingMessage, token: string): boolean {
  const got = Buffer.from(req.headers.authorization || '');
  const want = Buffer.from(`Bearer ${token}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

// TLS for these surfaces (issue #35). With INTERNAL_API_TLS_CERT and
// INTERNAL_API_TLS_KEY set to PEM files, they serve HTTPS, so the bearer token
// isn't sent in clear on the LAN. Callers trust the certificate through
// NODE_EXTRA_CA_CERTS (or the system store). Unset means plain HTTP, as before.
export function internalTlsOptions(env: NodeJS.ProcessEnv = process.env): ServerOptions | undefined {
  const certPath = env.INTERNAL_API_TLS_CERT || '';
  const keyPath = env.INTERNAL_API_TLS_KEY || '';
  if (!certPath && !keyPath) return undefined;
  if (!certPath || !keyPath) {
    console.error('FATAL: set both INTERNAL_API_TLS_CERT and INTERNAL_API_TLS_KEY, or neither');
    process.exit(1);
  }
  try {
    return { cert: readFileSync(certPath), key: readFileSync(keyPath) };
  } catch (err) {
    console.error(`FATAL: can't read the internal API TLS certificate or key: ${(err as Error).message}`);
    process.exit(1);
  }
}
