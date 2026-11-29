// src/middleware/controlAuth.ts
// The external control API's only authentication. It deliberately does NOT
// look at cookies, console JWTs or the intercom-client's JWT: control tokens
// are opaque `pc_<id>.<secret>` strings verified against their own table, and
// are useless on every console route (those use requireAuth/JWT verification).
import { Request, Response, NextFunction } from 'express';
import { controlDeps, verifyControlClient, type ControlClient } from '../services/controlTokens';
import { controlLimiter } from '../services/controlRateLimit';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express { interface Request { controlClient?: ControlClient } }
}

// Even unauthenticated attempts are audited, but with no identity and no
// header value -a bad token must never reach a log or an audit row.
function refused(path: string, result: string): Promise<void> {
  return controlDeps.audit('control:unknown', 'control_client', 'unknown', 'update',
    { result, path }).catch(() => { /* audit is never call-critical */ });
}

export async function requireControlToken(req: Request, res: Response, next: NextFunction): Promise<void> {
  const header = req.headers['authorization'];
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) {
    await refused(req.path, 'missing_credentials');
    res.status(401).json({ error: 'A control bearer token is required' });
    return;
  }
  const client = await verifyControlClient(controlDeps, header.slice(7).trim());
  if (!client) {
    await refused(req.path, 'invalid_token');
    res.status(401).json({ error: 'Invalid, expired or revoked control token' });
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
