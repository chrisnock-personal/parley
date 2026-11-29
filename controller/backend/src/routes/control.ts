// src/routes/control.ts - issue #8's narrow external control API.
//
// Companion/Stream Deck buttons only ASK the desk's browser to act. Nothing
// here places a SIP call, changes a mute, or accepts free-form data: every
// group code and preset name must already be on that token's server-side
// allow-list (and the group must still be on the user's buttons). The browser
// executes the command locally over its own intercom-client session.
import express, { Request, Response } from 'express';
import { requireControlToken, requireSecureControl } from '../middleware/controlAuth';
import type { AuditAction } from '../services/auditService';
import { controlDeps, groupStillAllowed, type ControlScope } from '../services/controlTokens';
import { publishControlCommand, type NewControlCommand } from '../services/controlCommands';

const router = express.Router();
// TLS first: no token is even read over plain HTTP unless the trusted-LAN
// opt-in is set on both nginx and the backend.
router.use(requireSecureControl);
router.use(requireControlToken);

function validCode(code: string): boolean {
  return /^[^\x00-\x1f/\\]{1,40}$/.test(code);
}
function validName(name: string): boolean {
  return /^[^\x00-\x1f/\\]{1,40}$/.test(name);
}


async function accept(req: Request, res: Response, scope: ControlScope, action: string,
  auditAction: AuditAction, command: NewControlCommand, metadata: Record<string, unknown> = {}) {
  const client = req.controlClient!;
  const actor = `control:${client.id}`;
  if (!client.scopes.includes(scope)) {
    await controlDeps.audit(actor, 'control_client', client.id, auditAction,
      { action, result: 'scope_denied', scope, ...metadata });
    res.status(403).json({ error: `This client does not have ${scope}` });
    return;
  }
  if ('code' in command) {
    if (!validCode(command.code)) {
      await controlDeps.audit(actor, 'control_client', client.id, auditAction,
        { action, result: 'invalid_group', ...metadata });
      res.status(400).json({ error: 'Invalid group code' });
      return;
    }
    if (!await groupStillAllowed(controlDeps, client, command.code)) {
      await controlDeps.audit(actor, 'control_client', client.id, auditAction,
        { action, result: 'not_allowed', group: command.code, ...metadata });
      res.status(404).json({ error: 'Group is not on this client\'s allow-list' });
      return;
    }
  } else if (!validName(command.name) || !client.allowed_presets.includes(command.name)) {
    await controlDeps.audit(actor, 'control_client', client.id, auditAction,
      { action, result: 'not_allowed', ...metadata });
    res.status(404).json({ error: 'Preset is not on this client\'s allow-list' });
    return;
  }

  // publishControlCommand fills in the id, so both tabs and the audit row can
  // refer to the same command without trusting one from the caller.
  const delivered = publishControlCommand(client.directory_user_id, command) > 0;
  await controlDeps.audit(actor, 'control_client', client.id, auditAction,
    { action, result: delivered ? 'delivered' : 'no_client_connected', scope, ...metadata });
  res.status(202).json({ ok: true, delivered });
}

router.post('/groups/:code/join', (req, res, next) => {
  void accept(req, res, 'groups:join', 'group_join', 'group_join',
    { kind: 'group_join', code: req.params.code }, { group: req.params.code }).catch(next);
});

router.post('/groups/:code/leave', (req, res, next) => {
  void accept(req, res, 'groups:leave', 'group_leave', 'group_leave',
    { kind: 'group_leave', code: req.params.code }, { group: req.params.code }).catch(next);
});

// Two separate, bodyless routes rather than a JSON `held` field: a Companion
// button can be configured with plain URLs for press and release, and there
// is no free-form payload to validate.
router.post('/groups/:code/ptt/down', (req, res, next) => {
  void accept(req, res, 'ptt', 'ptt_grant', 'ptt_grant',
    { kind: 'ptt', code: req.params.code, held: true }, { group: req.params.code }).catch(next);
});

router.post('/groups/:code/ptt/up', (req, res, next) => {
  void accept(req, res, 'ptt', 'ptt_release', 'ptt_release',
    { kind: 'ptt', code: req.params.code, held: false }, { group: req.params.code }).catch(next);
});

router.post('/presets/:name/trigger', (req, res, next) => {
  void accept(req, res, 'presets:trigger', 'preset_trigger', 'update',
    { kind: 'preset_trigger', name: req.params.name }, { preset: req.params.name }).catch(next);
});

export default router;
