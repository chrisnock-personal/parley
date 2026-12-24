// Cross-site request check for cookie sessions.
//
// The browser session cookie can be sent with a request that a page on another
// site starts. Every console browser request sends a custom header, and a
// cross-origin page cannot add it without a CORS preflight, which it does not get.
// Clients that use a Bearer token send no session cookie and are not affected.
import type { Request, Response, NextFunction } from 'express';

export const APP_REQUEST_HEADER = 'x-parley-request';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// Every cookie that can carry a login. The console operator session and the
// intercom client session are both set as cookies by the server, so both
// need the check.
export const SESSION_COOKIES = ['intercom_session', 'intercom_client_session'] as const;

export function requireAppRequestHeader(req: Request, res: Response, next: NextFunction): void {
  if (SAFE_METHODS.has(req.method)) return next();
  const cookies = (req as Request & { cookies?: Record<string, string> }).cookies;
  if (!SESSION_COOKIES.some((name) => cookies?.[name])) return next();
  if (req.headers[APP_REQUEST_HEADER] === '1') return next();
  res.status(403).json({ error: 'This request must come from the Parley web app' });
}
