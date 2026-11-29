// src/routes/live.ts
// Read-only "what's true right now" status for the console's Live view —
// registrations + in-progress calls, polled live from pbx-core. See
// services/pbxCoreService.ts.
import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/session';
import { audit } from '../services/auditService';
import { listGroups } from '../services/groupService';
import { listDirectoryUsers } from '../services/directoryUserService';
import * as pbxCore from '../services/pbxCoreService';
import { getSnapshot, subscribeConsole } from '../services/liveHub';
import { openStream } from '../services/stream';
import { query } from '../db/pool';
import { applyBulkMute, listBulkMutes, setGroupMute, undoBulkMute } from '../services/remoteMuteService';
import { muteDeps } from '../services/muteDeps';

const router = Router();
router.use(requireAuth);

// Plus who's talking right now (group dial code + extension), from the
// transcriber; best-effort, so a transcriber that's down means nobody shows
// as talking rather than an error.
router.get('/', async (_req, res, next) => {
  try { res.json(await getSnapshot()); } catch (err) { next(err); }
});

// The same, pushed whenever it changes (issue #12).
router.get('/stream', (req, res) => {
  const u = req.user!;
  openStream(req, res, (send) => subscribeConsole(send), {
    exp: (u as unknown as { exp?: number }).exp,
    stillAllowed: async () => {
      const r = await query<{ ok: boolean }>(`SELECT is_active AS ok FROM users WHERE id = $1`, [u.id]);
      return !!r.rows[0]?.ok;
    },
  });
});

// Remote mute (issue #9): { group: dial code, extension, muted }. Editors and
// admins; audited against the group. The person still hears the group.
router.post('/mute', requireRole('admin', 'editor'), async (req, res, next) => {
  try {
    const { group, extension, muted } = req.body ?? {};
    if (typeof group !== 'string' || typeof extension !== 'string' || typeof muted !== 'boolean') {
      return res.status(400).json({ error: 'group, extension and muted are required' });
    }
    const [groups, users] = await Promise.all([listGroups(), listDirectoryUsers()]);
    const g = groups.find((x) => x.dial_code === group);
    if (!g) return res.status(404).json({ error: 'No such group' });
    const who = users.find((u) => u.extension === extension)?.name ?? extension;
    // Saved first (issue #19): pbx-core loads these at start and every
    // minute, so a mute outlives a pbx-core restart. The label shown to the
    // muted person is "the Director"; the audit entry keeps the actor's email.
    const r = await setGroupMute(muteDeps, {
      groupId: g.id, group, extension, muted, by: muted ? 'the Director' : req.user!.email,
    });
    await audit(req.user!.email, 'group', g.id, 'update', { member: who, muted });
    res.json({ ok: true, applied: r.applied });
  } catch (err) { next(err); }
});

// ── Mute everyone but… (issue #24) ──────────────────────────────────────────
// One action on the console, with one Undo. The service saves the old mute
// state per person, so Undo restores that state instead of unmuting people
// who were already muted before the action.
router.get('/mute-all', async (_req, res, next) => {
  try { res.json(await listBulkMutes(muteDeps)); } catch (err) { next(err); }
});

router.post('/mute-all', requireRole('admin', 'editor'), async (req, res, next) => {
  try {
    const { group, except } = req.body ?? {};
    if (typeof group !== 'string' || !Array.isArray(except) || !except.every((e) => typeof e === 'string')) {
      return res.status(400).json({ error: 'group and except (an array of extensions) are required' });
    }
    const g = (await listGroups()).find((x) => x.dial_code === group);
    if (!g) return res.status(404).json({ error: 'No such group' });
    const r = await applyBulkMute(muteDeps, {
      groupId: g.id, group, except, actor: req.user!.email, by: 'the Director',
    });
    await audit(req.user!.email, 'group', g.id, 'update', {
      bulk_mute: 'mute everyone but', except: r.spared, count: r.targets.length, failed: r.failed.length,
    });
    res.json({ ok: true, ...r });
  } catch (err) { next(err); }
});

router.post('/mute-all/undo', requireRole('admin', 'editor'), async (req, res, next) => {
  try {
    const { group } = req.body ?? {};
    if (typeof group !== 'string') return res.status(400).json({ error: 'group is required' });
    const g = (await listGroups()).find((x) => x.dial_code === group);
    if (!g) return res.status(404).json({ error: 'No such group' });
    const r = await undoBulkMute(muteDeps, { groupId: g.id, group, by: req.user!.email });
    if (!r) return res.status(404).json({ error: 'No bulk mute to undo in this group' });
    await audit(req.user!.email, 'group', g.id, 'update', {
      bulk_mute: 'undone', count: r.restored, failed: r.failed.length,
    });
    res.json({ ok: true, ...r });
  } catch (err) { next(err); }
});

export default router;
