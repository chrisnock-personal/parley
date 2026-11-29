// src/middleware/controlAuth.ts
// The external control API's only authentication. It deliberately does NOT
// look at cookies, console JWTs or the intercom-client's JWT: control tokens
// are opaque `pc_<id>.<secret>` strings verified against their own table, and
// are useless on every console route (those use requireAuth/JWT verification).
//
// Two guards run before any token is checked: HTTPS (a control token can open
// a desk mic, so plain HTTP is opt-in for trusted LANs only) and a small
// per-IP cap on refusals, so a wrong token can't grow the audit table without
// limit.
import { Request, Response, NextFunction } from 'express';
import config from '../config';
import { controlDeps, verifyControlClient, type ControlClient } from '../services/controlTokens';
import { controlLimiter, controlRefusalLimiter } from '../services/controlRateLimit';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express { interface Request { controlClient?: ControlClient } }
}

/** nginx sets this per server block; direct callers don't get the benefit. */
export function requireSecureControl(req: Request, res: Response, next: NextFunction): void {
  if (config.controlAllowPlainHttp) { next(); return; }
  const forwarded = req.headers['x-forwarded-proto'];
  const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  const proto = raw?.split(',')[0].trim().toLowerCase();
  if (proto === 'https' || req.secure) { next(); return; }
  // No token lookup or audit here: nothing credential-bearing was accepted.
  res.status(403).json({ error: 'The control API requires HTTPS' });
}

// nginx appends the real peer address last in X-Forwarded-For; an earlier
// comma-separated hop is supplied by the caller and can be spoofed.
function requestIp(req: Request): string {
  const xff = req.headers['x-forwarded-for'];
  const raw = Array.isArray(xff) ? xff[xff.length - 1] : xff;
  const lastHop = raw?.split(',').map((s) => s.trim()).filter(Boolean).pop();
  return lastHop || req.socket.remoteAddress || 'unknown';
}

// Even unauthenticated attempts are audited, but with no identity and no
// header value -a bad token must never reach a log or an audit row.
async function auditRefusal(req: Request, res: Response, result: string, message: string): Promise<void> {
  controlRefusalLimiter.record(requestIp(req));
  await controlDeps.audit('control:unknown', 'control_client', 'unknown', 'update',
    { result, path: req.path }).catch(() => { /* audit is never call-critical */ });
  res.status(401).json({ error: message });
}

// Checked BEFORE the token is verified: an IP with no budget left costs
// neither a DB lookup nor an audit row. A valid token never spends this
// budget, so a busy button panel isn't punished for its refusals elsewhere.
function refusalBudgetGone(req: Request, res: Response): boolean {
  if (controlRefusalLimiter.remaining(requestIp(req)) > 0) return false;
  res.status(429).json({ error: 'Too many refused control requests' });
  return true;
}

export async function requireControlToken(req: Request, res: Response, next: NextFunction): Promise<void> {
  const header = req.headers['authorization'];
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) {
    if (refusalBudgetGone(req, res)) return;
    await auditRefusal(req, res, 'missing_credentials', 'A control bearer token is required');
    return;
  }
  if (refusalBudgetGone(req, res)) return;
  const client = await verifyControlClient(controlDeps, header.slice(7).trim());
  if (!client) {
    await auditRefusal(req, res, 'invalid_token', 'Invalid, expired or revoked control token');
    return;
  }

  if (!controlLimiter.allow(client.id)) {
    // Audit the refusal too, but never the header: tokens stay out of logs.
    await controlDeps.audit(`control:${client.id}`, 'control_client', client.id, 'update',
      { result: 'rate_limited', path: req.path }).catch(() => { /* audit is never call-critical */ });
    res.status(429).json({ error: 'Too many control requests' });
    return;
  }
  req.controlClient = client;
  next();
}
