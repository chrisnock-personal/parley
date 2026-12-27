// src/services/pbxService.ts
// Orchestrates intercom sessions. In Phase 1 the controller drives each
// endpoint's own container-sip-endpoint REST API to place/answer/mute; the
// pbx-core (drachtio) then handles auto-answer + rtpengine media anchoring
// when the initiator dials the target's AOR.
//
// Direct   → initiator POST /api/call { target: <callee dial string> }
// End      → initiator POST /api/hangup
// PTT mute → endpoint  POST /api/hold  (a=sendonly, stops transmitting)
// PTT talk → endpoint  POST /api/resume
// Group    → Phase 2 (server-side mixer). Stubbed here.
import { open as openSecret } from './secretBox';
import { query, queryOne } from '../db/pool';
import { createError } from '../middleware/errorHandler';
import { audit } from './auditService';
import { endReasonWith, failedHangups } from './hangupReport';
import { getGroup, getGroupByDialCode } from './groupService';
import { IntercomClientSessionUser } from '../middleware/intercomClientSession';

// Must match pbx-core's config.groupPrefix (src/config.ts, GROUP_PREFIX env).
// Kept as a constant here rather than shared code since pbx-core and the
// controller are separate deployables; if you change one, change both.
const GROUP_PREFIX = process.env.GROUP_PREFIX || '*8';

interface EndpointRow { id: string; name: string; aor: string; rest_url: string | null; api_token: string | null; }

async function getEndpoint(id: string): Promise<EndpointRow> {
  const ep = await queryOne<EndpointRow>(
    `SELECT id, name, aor, rest_url, api_token FROM intercom_endpoints WHERE id = $1 AND enabled = TRUE`, [id]);
  if (!ep) throw createError('Endpoint not found or disabled', 404);
  return ep;
}

function dialString(aor: string): string {
  // sip:1002@intercom.lab -> 1002 (container-sip-endpoint /api/call takes a target)
  return aor.replace(/^sips?:/, '').split('@')[0];
}

interface DialableMember { endpoint_id: string; rest_url: string | null; api_token: string | null; can_talk: boolean; }

// A separate query from groupService.ts's listMembers()/GroupMember -that
// one's result is serialized directly to JSON by GET /groups/:id/members
// (routes/groups.ts), so api_token must never be added to it or that route
// would hand every member's token straight to the console/browser. This
// query is internal to pbxService.ts only.
async function listDialableMembers(groupId: string): Promise<DialableMember[]> {
  const { rows } = await query<DialableMember>(
    `SELECT m.endpoint_id, e.rest_url, e.api_token, m.can_talk
     FROM intercom_group_members m
     JOIN intercom_endpoints e ON e.id = m.endpoint_id
     WHERE m.group_id = $1`, [groupId]);
  return rows;
}

// `token` is optional and omitted entirely when null -see migration 012's
// comment on why this is a deliberately gradual rollout (no known endpoint
// implementation expects this header yet).
async function post(restUrl: string, path: string, body?: unknown, token?: string | null): Promise<Response> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const resp = await fetch(`${restUrl}${path}`, {
    method: 'POST',
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!resp.ok) throw createError(`Endpoint ${path} failed: HTTP ${resp.status}`, 502);
  return resp;
}

/** Start a direct intercom call from one endpoint to another. */
export async function startDirect(actor: string, initiatorId: string, targetId: string): Promise<{ sessionId: string }> {
  const initiator = await getEndpoint(initiatorId);
  const target = await getEndpoint(targetId);
  if (!initiator.rest_url) throw createError('Initiator has no REST url to drive', 400);

  const session = await queryOne<{ id: string }>(
    `INSERT INTO intercom_sessions (kind, initiator_endpoint_id, target_endpoint_id, state)
     VALUES ('direct', $1, $2, 'active') RETURNING id`, [initiator.id, target.id]);
  const sessionId = session!.id;

  await query(
    `INSERT INTO intercom_session_participants (session_id, endpoint_id) VALUES ($1,$2),($1,$3)`,
    [sessionId, initiator.id, target.id]);

  try {
    // pbx-core injects the auto-answer header + anchors media when this dials.
    await post(initiator.rest_url, '/api/call', { target: dialString(target.aor) }, openSecret(initiator.api_token));
  } catch (err) {
    await query(`UPDATE intercom_sessions SET state='failed', ended_at=now(), end_reason=$2 WHERE id=$1`,
      [sessionId, (err as Error).message]);
    throw err;
  }
  await audit(actor, 'session', sessionId, 'call_start',
    { kind: 'direct', from: initiator.name, to: target.name });
  return { sessionId };
}

/** End a session and hang up its endpoints. */
/**
 * End a session. Returns the endpoints whose hang-up failed (GH #100): the
 * session is still marked ended, but the end reason and audit entry name them,
 * and the caller can tell the operator which endpoint may still be up.
 */
export async function endSession(actor: string, sessionId: string, reason = 'operator'): Promise<{ ok: boolean; failed: string[] }> {
  const parts = await query<{ endpoint_id: string; name: string; rest_url: string | null; api_token: string | null }>(
    `SELECT p.endpoint_id, e.name, e.rest_url, e.api_token
     FROM intercom_session_participants p
     JOIN intercom_endpoints e ON e.id = p.endpoint_id
     WHERE p.session_id = $1 AND p.left_at IS NULL`, [sessionId]);
  const results = await Promise.allSettled(parts.rows.map(p => p.rest_url ? post(p.rest_url, '/api/hangup', undefined, openSecret(p.api_token)) : Promise.resolve()));
  const failed = failedHangups(parts.rows, results);
  for (const name of failed) console.error(`[hangup] ${name} did not hang up for session ${sessionId}`);
  const storedReason = endReasonWith(reason, failed);
  await query(`UPDATE intercom_session_participants SET left_at=now() WHERE session_id=$1 AND left_at IS NULL`, [sessionId]);
  await query(`UPDATE intercom_sessions SET state='ended', ended_at=now(), end_reason=$2 WHERE id=$1 AND state='active'`,
    [sessionId, storedReason]);
  await audit(actor, 'session', sessionId, 'call_end', { reason, failed_hangups: failed });
  return { ok: failed.length === 0, failed };
}

/** PTT floor: mute (hold/sendonly) or unmute (resume) one participant. */
export async function setPtt(actor: string, sessionId: string, endpointId: string, muted: boolean): Promise<void> {
  const ep = await getEndpoint(endpointId);
  if (ep.rest_url) await post(ep.rest_url, muted ? '/api/hold' : '/api/resume', undefined, openSecret(ep.api_token));
  await query(`UPDATE intercom_session_participants SET muted=$3 WHERE session_id=$1 AND endpoint_id=$2`,
    [sessionId, endpointId, muted]);
  await audit(actor, 'session', sessionId, muted ? 'ptt_release' : 'ptt_grant', { endpoint: ep.name });
}

/**
 * Start a group open-mic session. Each member with can_talk=true has their
 * own endpoint dial the group's conference extension (GROUP_PREFIX + dial_code)
 * -pbx-core routes that to FreeSWITCH's mod_conference (see pbx-core/src/groups.ts).
 * Listen-only members (can_talk=false, e.g. announce-zone receivers) are not
 * dialled out from here; add them as a future enhancement if a receiving
 * endpoint needs to join without transmitting (container-sip-endpoint has no
 * live mic anyway, so it's a safe no-op for that endpoint kind today).
 * PTT floor control (setPtt) reuses the same per-endpoint hold/resume as
 * direct calls -the mixer needs no server-side mute logic.
 */
export async function startGroup(actor: string, groupId: string): Promise<{ sessionId: string }> {
  const group = await getGroup(groupId);
  const members = await listDialableMembers(groupId);
  const talkers = members.filter(m => m.can_talk && m.rest_url);
  if (talkers.length === 0) throw createError('Group has no talking members with a REST url', 400);

  const session = await queryOne<{ id: string }>(
    `INSERT INTO intercom_sessions (kind, group_id, state, bridge_ref)
     VALUES ('group', $1, 'active', $2) RETURNING id`,
    [group.id, `${GROUP_PREFIX}${group.dial_code}`]
  );
  const sessionId = session!.id;

  await Promise.all(members.map(m =>
    query(`INSERT INTO intercom_session_participants (session_id, endpoint_id, muted) VALUES ($1,$2,$3)`,
      [sessionId, m.endpoint_id, !m.can_talk])
  ));

  const dialString = `${GROUP_PREFIX}${group.dial_code}`;
  const results = await Promise.allSettled(
    talkers.map(m => post(m.rest_url!, '/api/call', { target: dialString }, openSecret(m.api_token)))
  );
  const failed = results.filter(r => r.status === 'rejected');
  if (failed.length === results.length) {
    await query(`UPDATE intercom_sessions SET state='failed', ended_at=now(), end_reason='all members failed to join' WHERE id=$1`, [sessionId]);
    throw createError('No member could join the conference', 502);
  }

  await audit(actor, 'session', sessionId, 'call_start', {
    kind: 'group', group: group.name, dialString, joined: results.length - failed.length, failed: failed.length,
  });
  return { sessionId };
}

// ── Intercom client call tracking ────────────────────────────────────────
// Intercom clients dial directly over SIP through pbx-core -none of the
// above endpoint-driven orchestration is involved -so these are pinged
// separately by the intercom client itself (routes/intercomClient.ts's
// /call-events) rather than being the thing that places the call.
// Best-effort: a reporting failure here must never be allowed to affect an
// actual call, so callers treat these as fire-and-forget.

async function getDirectoryUserIdByExtension(extension: string): Promise<string | null> {
  const row = await queryOne<{ id: string }>(
    `SELECT id FROM intercom_directory_users WHERE LOWER(extension) = LOWER($1)`, [extension]);
  return row?.id ?? null;
}

export async function recordIntercomClientCallStart(
  intercomClientUser: IntercomClientSessionUser,
  clientCallId: string,
  kind: 'direct' | 'group',
  direction: 'outgoing' | 'incoming',
  counterpartExtension: string,
): Promise<{ sessionId: string } | null> {
  const groupId = kind === 'group' ? (await getGroupByDialCode(counterpartExtension))?.id ?? null : null;
  const counterpartDirectoryUserId = kind === 'direct' ? await getDirectoryUserIdByExtension(counterpartExtension) : null;

  const initiatorId = direction === 'outgoing' ? intercomClientUser.id : counterpartDirectoryUserId;
  const targetId    = direction === 'outgoing' ? counterpartDirectoryUserId : intercomClientUser.id;

  const session = await queryOne<{ id: string }>(
    `INSERT INTO intercom_sessions
       (kind, initiator_directory_user_id, target_directory_user_id, group_id, state, client_call_id)
     VALUES ($1,$2,$3,$4,'active',$5) RETURNING id`,
    [kind, initiatorId, targetId, groupId, clientCallId]);
  if (!session) return null;

  await audit(intercomClientUser.extension, 'session', session.id, 'call_start', {
    kind, direction, from: intercomClientUser.extension, counterpart: counterpartExtension,
  });
  return { sessionId: session.id };
}

export async function recordIntercomClientCallEnd(
  intercomClientUser: IntercomClientSessionUser,
  clientCallId: string,
  reason?: string,
): Promise<void> {
  const result = await queryOne<{ id: string }>(
    `UPDATE intercom_sessions SET state='ended', ended_at=now(), end_reason=$2
     WHERE client_call_id = $1 AND state = 'active' RETURNING id`,
    [clientCallId, reason ?? null]);
  if (!result) return; // no matching active session -nothing to end, nothing to audit
  await audit(intercomClientUser.extension, 'session', result.id, 'call_end', { reason });
}
