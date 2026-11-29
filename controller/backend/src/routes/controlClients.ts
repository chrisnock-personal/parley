// src/routes/controlClients.ts - console-admin management of external control
// tokens (issue #8). Mounted under /api/v1/admin/control-clients, so it is
// behind the normal console JWT + admin role. The tokens created here cannot
// authenticate these routes: requireAuth only accepts console JWTs.
import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/session';
import {
  ControlTokenError, controlDeps, issueControlClient, listControlClients, revokeControlClient,
} from '../services/controlTokens';

const router = Router();
router.use(requireAuth, requireRole('admin'));

router.get('/', async (_req, res, next) => {
  try { res.json(await listControlClients(controlDeps)); }
  catch (err) { next(err); }
});

router.post('/', async (req, res, next) => {
  try {
    const b = req.body ?? {};
    const { client, token } = await issueControlClient(controlDeps, {
      name: b.name,
      directoryUserId: b.directoryUserId ?? b.directory_user_id,
      scopes: b.scopes,
      allowedGroups: b.allowedGroups ?? b.allowed_groups ?? [],
      allowedPresets: b.allowedPresets ?? b.allowed_presets ?? [],
      days: b.days ?? b.expiresInDays ?? 90,
      actor: req.user!.email,
    });
    // The only time the secret is ever returned. No hash, and never in an
    // audit row or log.
    res.status(201).json({ client, token });
  } catch (err) {
    if (err instanceof ControlTokenError) { res.status(err.status).json({ error: err.message }); return; }
    next(err);
  }
});

router.delete('/:id', async (req, res, next) => {
  try {
    if (!await revokeControlClient(controlDeps, req.params.id, req.user!.email)) {
      res.status(404).json({ error: 'Client not found or already revoked' });
      return;
    }
    res.json({ ok: true });
  } catch (err) { next(err); }
});

export default router;
