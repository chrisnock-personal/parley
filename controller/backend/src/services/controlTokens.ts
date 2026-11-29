// src/services/controlTokens.ts
// Issue/verify/revoke the narrow bearer tokens used by an external button
// panel (issue #8). These are NOT console sessions: no JWT, no cookie, no
// role, and no path back into /api/v1. A token is bound to one directory user
// and to explicit lists of group dial codes and preset names supplied by the
// admin; there is deliberately no wildcard, no bulk action and no mute scope.
//
// The plaintext token is `pc_<id>.<48 hex chars>` and is shown once. Only the
// SHA-256 digest of the secret part is stored, so a database leak can't be
// replayed. Verification looks the row up by id and compares digests with
// timingSafeEqual. Every function takes its dependencies so the tests can run
// without Postgres.
import * as crypto from 'crypto';
import { query } from '../db/pool';
import { audit, type AuditAction } from './auditService';

/** The only actions a control token can ever be granted. */
export const CONTROL_SCOPES = ['groups:join', 'groups:leave', 'presets:trigger', 'ptt'] as const;
export type ControlScope = typeof CONTROL_SCOPES[number];
export const MAX_TOKEN_DAYS = 90;
export const TOKEN_PREFIX = 'pc_';
const SECRET_BYTES = 24;
const TOKEN_RE = /^pc_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([0-9a-f]{48})$/;

export interface ControlClient {
  id: string;
  name: string;
  directory_user_id: string;
  extension: string;
  scopes: string[];
  allowed_groups: string[];
  allowed_presets: string[];
  created_by: string;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
  last_used_at: string | null;
}

export interface ControlQueryResult {
  rows: Record<string, any>[];
  rowCount?: number | null;
}
export interface ControlQuery {
  (sql: string, params?: unknown[]): Promise<ControlQueryResult>;
}
export interface ControlDeps {
  query: ControlQuery;
  now: () => Date;
  audit: (actor: string, entityType: string, entityId: string, action: AuditAction, metadata?: Record<string, unknown>) => Promise<void>;
}
export const controlDeps: ControlDeps = { query, now: () => new Date(), audit };

export class ControlTokenError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export interface IssueInput {
  name: string;
  directoryUserId: string;
  scopes: string[];
  allowedGroups: string[];
  allowedPresets: string[];
  days: number;
  actor: string;
}

function cleanList(values: unknown, label: string, maxLength: number, maxItems = 100): string[] {
  if (!Array.isArray(values)) throw new ControlTokenError(400, `${label} must be a list`);
  const out: string[] = [];
  for (const v of values) {
    if (typeof v !== 'string' || !v.trim() || v.length > maxLength) {
      throw new ControlTokenError(400, `${label} entries must be non-empty strings of at most ${maxLength} characters`);
    }
    if (!out.includes(v.trim())) out.push(v.trim());
  }
  if (out.length > maxItems) throw new ControlTokenError(400, `At most ${maxItems} ${label} entries`);
  return out;
}

export function sha256(secret: string): string {
  return crypto.createHash('sha256').update(secret, 'utf8').digest('hex');
}

/** A real constant-time comparison over two 32-byte hex digests. */
export function digestEquals(a: string, b: string): boolean {
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  // Keep the comparison path (including a wrong-shaped stored value) the
  // same length. Only 32-byte values are valid digests.
  const zero = Buffer.alloc(32);
  const safeLeft = left.length === 32 ? left : zero;
  const safeRight = right.length === 32 ? right : zero;
  return crypto.timingSafeEqual(safeLeft, safeRight) && left.length === 32 && right.length === 32;
}

export function parseToken(presented: string | null | undefined): { id: string; secret: string } | null {
  if (typeof presented !== 'string') return null;
  const m = TOKEN_RE.exec(presented);
  return m ? { id: m[1], secret: m[2] } : null;
}

function rowToClient(r: Record<string, any>): ControlClient {
  return {
    id: r.id, name: r.name, directory_user_id: r.directory_user_id,
    extension: r.extension ?? '', scopes: r.scopes ?? [],
    allowed_groups: r.allowed_groups ?? [], allowed_presets: r.allowed_presets ?? [],
    created_by: r.created_by, created_at: r.created_at, expires_at: r.expires_at,
    revoked_at: r.revoked_at ?? null, last_used_at: r.last_used_at ?? null,
  };
}

const CLIENT_COLUMNS = `t.id, t.name, t.directory_user_id, u.extension, u.enabled,
  t.token_hash, t.scopes, t.allowed_groups, t.allowed_presets, t.created_by,
  t.created_at, t.expires_at, t.revoked_at, t.last_used_at`;

/** Admin-side issue. The returned token is the only time the secret exists. */
export async function issueControlClient(deps: ControlDeps, input: IssueInput):
  Promise<{ client: ControlClient; token: string }> {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 60) throw new ControlTokenError(400, 'Give the client a name (1-60 characters)');
  if (!Array.isArray(input.scopes) || !input.scopes.length) throw new ControlTokenError(400, 'Choose at least one scope');
  const scopes = cleanList(input.scopes, 'scopes', 30, CONTROL_SCOPES.length) as string[];
  for (const s of scopes) {
    if (!(CONTROL_SCOPES as readonly string[]).includes(s)) {
      throw new ControlTokenError(400, `Unknown scope: ${s}`);
    }
  }
  const allowedGroups = cleanList(input.allowedGroups ?? [], 'allowed groups', 40);
  const allowedPresets = cleanList(input.allowedPresets ?? [], 'allowed presets', 40);
  if ((scopes.includes('groups:join') || scopes.includes('groups:leave') || scopes.includes('ptt')) && !allowedGroups.length) {
    throw new ControlTokenError(400, 'Group scopes need at least one allowed group');
  }
  if (scopes.includes('presets:trigger') && !allowedPresets.length) {
    throw new ControlTokenError(400, 'presets:trigger needs at least one allowed preset name');
  }
  const days = input.days;
  if (!Number.isInteger(days) || days < 1 || days > MAX_TOKEN_DAYS) {
    throw new ControlTokenError(400, `Expiry must be 1-${MAX_TOKEN_DAYS} days`);
  }
  const { rows: users } = await deps.query(
    'SELECT id FROM intercom_directory_users WHERE id = $1', [input.directoryUserId]);
  if (!users.length) throw new ControlTokenError(404, 'Directory user not found');
  // A group must be on that person's buttons now; the console can add/remove
  // buttons later, and each command re-checks the current button list too.
  const { rows: buttons } = await deps.query(
    `SELECT target_group_dial_code FROM intercom_directory_user_buttons
      WHERE directory_user_id = $1 AND button_type = 'group' AND target_group_dial_code IS NOT NULL`,
    [input.directoryUserId]);
  const have = new Set(buttons.map((b) => b.target_group_dial_code as string));
  const unknown = allowedGroups.filter((code) => !have.has(code));
  if (unknown.length) throw new ControlTokenError(400, `Not this user's groups: ${unknown.join(', ')}`);

  const id = crypto.randomUUID();
  const secret = crypto.randomBytes(SECRET_BYTES).toString('hex');
  const token = `${TOKEN_PREFIX}${id}.${secret}`;
  const expiresAt = new Date(deps.now().getTime() + days * 86_400_000).toISOString();
  const { rows } = await deps.query(
    `INSERT INTO intercom_control_tokens
       (id, name, directory_user_id, token_hash, scopes, allowed_groups, allowed_presets, created_by, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING id, name, directory_user_id, scopes, allowed_groups, allowed_presets,
               created_by, created_at, expires_at, revoked_at, last_used_at`,
    [id, name, input.directoryUserId, sha256(secret), scopes, allowedGroups, allowedPresets, input.actor, expiresAt]);
  await deps.audit(input.actor, 'control_client', id, 'create',
    { name, directory_user_id: input.directoryUserId, scopes, allowed_groups: allowedGroups,
      allowed_presets: allowedPresets, expires_at: expiresAt });
  return { client: rowToClient({ ...rows[0], extension: '' }), token };
}

/** Bearer verification. Returns null for anything that isn't a live token. */
export async function verifyControlClient(deps: ControlDeps, presented: string | null | undefined):
  Promise<ControlClient | null> {
  const parsed = parseToken(presented);
  if (!parsed) return null;
  const { rows } = await deps.query(
    `SELECT ${CLIENT_COLUMNS} FROM intercom_control_tokens t
       JOIN intercom_directory_users u ON u.id = t.directory_user_id
      WHERE t.id = $1`, [parsed.id]);
  const row = rows[0];
  // Compare even when the row is missing, so an unknown id and a wrong secret
  // take the same path. Never log either the presented token or the digest.
  const ok = digestEquals(row?.token_hash ?? '', sha256(parsed.secret));
  if (!row || !ok) return null;
  if (row.revoked_at) return null;
  if (new Date(row.expires_at).getTime() <= deps.now().getTime()) return null;
  // A disabled desk user can't be asked to talk; revoking their login stops
  // their buttons too, without having to find every token they had.
  if (row.enabled === false) return null;
  const client = rowToClient(row);
  await deps.query('UPDATE intercom_control_tokens SET last_used_at = $1 WHERE id = $2',
    [deps.now().toISOString(), client.id]);
  return client;
}

export async function listControlClients(deps: ControlDeps): Promise<ControlClient[]> {
  const { rows } = await deps.query(
    `SELECT ${CLIENT_COLUMNS} FROM intercom_control_tokens t
       JOIN intercom_directory_users u ON u.id = t.directory_user_id
      ORDER BY t.created_at DESC`);
  return rows.map(rowToClient);
}

export async function revokeControlClient(deps: ControlDeps, id: string, actor: string): Promise<boolean> {
  const { rowCount } = await deps.query(
    `UPDATE intercom_control_tokens SET revoked_at = $1
      WHERE id = $2 AND revoked_at IS NULL`, [deps.now().toISOString(), id]);
  const done = (rowCount ?? 0) > 0;
  if (done) await deps.audit(actor, 'control_client', id, 'delete', { result: 'revoked' });
  return done;
}

/** Current button check for each command, so removing a button is immediate. */
export async function groupStillAllowed(deps: ControlDeps, client: ControlClient, code: string): Promise<boolean> {
  if (!client.allowed_groups.includes(code)) return false;
  const { rows } = await deps.query(
    `SELECT id FROM intercom_directory_user_buttons
      WHERE directory_user_id = $1 AND button_type = 'group'
        AND target_group_dial_code = $2`, [client.directory_user_id, code]);
  return rows.length > 0;
}
