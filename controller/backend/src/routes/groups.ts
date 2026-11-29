// src/routes/groups.ts
import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/session';
import { audit } from '../services/auditService';
import * as groups from '../services/groupService';
import { invalidateUsers } from '../services/liveHub';
import { getSettings } from '../services/settingsService';

const router = Router();
router.use(requireAuth);

router.get('/', async (_req, res, next) => {
  try { res.json(await groups.listGroupsSummary()); } catch (err) { next(err); }
});

// How long a group set to "As Settings" keeps its transcripts and chat
// (#26), for the group page; Settings itself is admin-only.
router.get('/retention-default', async (_req, res, next) => {
  try { res.json({ days: (await getSettings()).transcript_retention_days }); } catch (err) { next(err); }
});

// Who has this group on their intercom client. Adding or removing someone
// goes through their own buttons (POST/DELETE /directory-users/:id/buttons).
router.get('/:id/holders', async (req, res, next) => {
  try { res.json(await groups.listGroupHolders(req.params.id)); } catch (err) { next(err); }
});

// Per-button flags set on the console's group page: can_talk for listen-only
// groups (issue #11), can_moderate for client-side mute controls (issue #24).
// Both are editor/admin actions; a client can only use a flag it has been
// given, never grant one.
router.patch('/:id/holders/:buttonId', requireRole('admin', 'editor'), async (req, res, next) => {
  try {
    const { can_talk, can_moderate } = req.body ?? {};
    if (can_talk === undefined && can_moderate === undefined) {
      return res.status(400).json({ error: 'can_talk or can_moderate is required' });
    }
    if (can_talk !== undefined && typeof can_talk !== 'boolean') return res.status(400).json({ error: 'can_talk must be true or false' });
    if (can_moderate !== undefined && typeof can_moderate !== 'boolean') return res.status(400).json({ error: 'can_moderate must be true or false' });
    const h = can_moderate !== undefined
      ? await groups.setHolderCanModerate(req.params.id, req.params.buttonId, can_moderate)
      : await groups.setHolderCanTalk(req.params.id, req.params.buttonId, can_talk as boolean);
    await audit(req.user!.email, 'group', req.params.id, 'update',
      can_moderate !== undefined ? { holder: h.name, can_moderate } : { holder: h.name, can_talk });
    invalidateUsers();
    res.json(h);
  } catch (err) { next(err); }
});

router.post('/', requireRole('admin', 'editor'), async (req, res, next) => {
  try {
    const g = await groups.createGroup(req.user!.email, req.body ?? {});
    await audit(req.user!.email, 'group', g.id, 'create', { name: g.name });
    res.status(201).json(g);
  } catch (err) { next(err); }
});

router.get('/:id', async (req, res, next) => {
  try { res.json(await groups.getGroup(req.params.id)); } catch (err) { next(err); }
});

router.patch('/:id', requireRole('admin', 'editor'), async (req, res, next) => {
  try {
    const g = await groups.updateGroup(req.user!.email, req.params.id, req.body ?? {});
    await audit(req.user!.email, 'group', g.id, 'update', req.body);
    invalidateUsers();
    res.json(g);
  } catch (err) { next(err); }
});

router.delete('/:id', requireRole('admin'), async (req, res, next) => {
  try {
    await groups.deleteGroup(req.params.id);
    await audit(req.user!.email, 'group', req.params.id, 'delete');
    res.json({ ok: true });
  } catch (err) { next(err); }
});

router.get('/:id/members', async (req, res, next) => {
  try { res.json(await groups.listMembers(req.params.id)); } catch (err) { next(err); }
});

router.post('/:id/members', requireRole('admin', 'editor'), async (req, res, next) => {
  try {
    const { endpointId, role, canTalk } = req.body ?? {};
    const m = await groups.addMember(req.params.id, endpointId, role, canTalk ?? true);
    await audit(req.user!.email, 'group', req.params.id, 'update', { added: endpointId });
    res.status(201).json(m);
  } catch (err) { next(err); }
});

router.delete('/:id/members/:endpointId', requireRole('admin', 'editor'), async (req, res, next) => {
  try {
    await groups.removeMember(req.params.id, req.params.endpointId);
    await audit(req.user!.email, 'group', req.params.id, 'update', { removed: req.params.endpointId });
    res.json({ ok: true });
  } catch (err) { next(err); }
});

export default router;
