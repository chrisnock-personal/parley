// src/routes/auth.ts
import { Router } from 'express';
import { authenticate, changePassword } from '../services/userService';
import { signToken, requireAuth } from '../middleware/session';
import { audit } from '../services/auditService';
import { forgetConsoleUser } from '../services/sessionCheck';
import { LoginThrottle, sendLoginLocked } from '../middleware/loginThrottle';
import config from '../config';

const router = Router();
// #66: guesses against console logins (admins included) are throttled per
// address and per account.
const consoleLogins = new LoginThrottle('console');
const NIL_UUID = '00000000-0000-0000-0000-000000000000';

router.post('/login', async (req, res, next) => {
  const { email, password } = req.body ?? {};
  const ip = req.ip ?? 'unknown';
  const wait = consoleLogins.retryAfter(ip, email);
  if (wait > 0) return sendLoginLocked(res, wait);
  try {
    let user;
    try {
      user = await authenticate(email, password);
    } catch (err) {
      if ((err as { statusCode?: number }).statusCode === 401) {
        // #72: a started lock is audited, so it is visible in the console's
        // log viewer and not only in the container log. audit_log.entity_id
        // is a UUID, so the nil UUID stands in and the submitted account name
        // (which may not match any user) goes in metadata, capped.
        if (consoleLogins.failed(ip, email)) {
          console.warn(`[login] console sign-ins locked after repeated failures (ip ${ip})`);
          await audit('system', 'user', NIL_UUID, 'lockout',
            { scope: 'console', ip, account: String(email ?? 'unknown').slice(0, 254) });
        }
      }
      throw err;
    }
    consoleLogins.succeeded(email);
    const token = signToken({ id: user.id, email: user.email, role: user.role });
    res.cookie('intercom_session', token, {
      httpOnly: true, sameSite: 'lax', secure: config.nodeEnv === 'production',
      maxAge: 8 * 60 * 60 * 1000,
    });
    await audit(user.email, 'user', user.id, 'login');
    res.json({ token, user: { id: user.id, email: user.email, role: user.role, password_changed: user.password_changed } });
  } catch (err) { next(err); }
});

router.post('/logout', requireAuth, async (req, res) => {
  res.clearCookie('intercom_session');
  await audit(req.user!.email, 'user', req.user!.id, 'logout');
  res.json({ ok: true });
});

router.get('/me', requireAuth, (req, res) => res.json({ user: req.user }));

router.post('/change-password', requireAuth, async (req, res, next) => {
  try {
    const { currentPassword, newPassword } = req.body ?? {};
    await changePassword(req.user!.id, currentPassword, newPassword);
    forgetConsoleUser(req.user!.id);
    await audit(req.user!.email, 'user', req.user!.id, 'update', { password_changed: true });
    res.json({ ok: true });
  } catch (err) { next(err); }
});

export default router;
