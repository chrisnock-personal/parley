// src/services/endpointTokenWarning.ts
// Warning for a saved endpoint whose API token would be sent over plain
// http:// (issue #35, step 6). Only a warning: refusing the call could break
// endpoints that already work. Kept free of database and config imports so
// it can be unit-tested on its own.

/** The warning text when the token would travel in clear, otherwise null. */
export function plainHttpTokenWarning(restUrl: string | null | undefined, hasToken: boolean): string | null {
  if (!hasToken || !restUrl) return null;
  if (!/^http:\/\//i.test(restUrl.trim())) return null;
  return 'its REST URL uses plain http://, so its API token is sent unencrypted. Switch the endpoint to https:// when its device supports it.';
}

// Once per endpoint per process, so the log is not filled every poll.
const warned = new Set<string>();

/** Logs the warning once for an endpoint id. Returns true when it logged. */
export function warnPlainHttpToken(endpointId: string, endpointName: string, restUrl: string | null, hasToken: boolean): boolean {
  const text = plainHttpTokenWarning(restUrl, hasToken);
  if (!text || warned.has(endpointId)) return false;
  warned.add(endpointId);
  console.warn(`[endpoints] ${endpointName}: ${text}`);
  return true;
}

/** Test helper: forget which endpoints were already warned about. */
export function resetPlainHttpTokenWarnings(): void {
  warned.clear();
}
