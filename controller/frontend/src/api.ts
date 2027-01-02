import { readStream } from './liveStream';
// src/api.ts -thin fetch wrapper for the intercom controller API.
const BASE = '/api/v1';

export interface SessionUser {
  id: string;
  email: string;
  role: string;
  password_changed?: boolean; // false: must choose a new password first (#36)
}

export interface Endpoint {
  id: string;
  name: string;
  aor: string;
  rest_url: string | null;
  kind: 'station' | 'announcer' | 'tap' | 'handset';
  enabled: boolean;
  status: 'online' | 'offline' | 'unknown';
  last_seen_at: string | null;
  last_error: string | null;
  last_latency_ms: number | null;
}

export interface IntercomSession {
  id: string;
  kind: 'direct' | 'group';
  state: 'active' | 'ended' | 'failed';
  initiator_name: string | null;
  target_name: string | null;
  group_name: string | null;
  started_at: string;
  ended_at: string | null;
  end_reason: string | null;
}

export interface Group {
  id: string;
  name: string;
  description: string | null;
  mode: 'talkback' | 'announce';
  ptt_default: boolean;
  dial_code: string;
  transcribe_enabled: boolean;
  chat_enabled: boolean;
  keep_days?: number | null; // transcripts/chat: null = Settings, 0 = don't keep, else days (#26)
  holder_count?: number; // people with a button for it (list only)
}

export interface GroupHolder {
  button_id: string; user_id: string; name: string; extension: string;
  can_talk: boolean; can_moderate: boolean; // issue #11 / #24
}

export interface BulkMuteState {
  group: string; name: string; except: string[]; by: string; at: string; count: number;
}

export interface GroupMember {
  id: string;
  group_id: string;
  endpoint_id: string;
  endpoint_name: string;
  rest_url: string | null;
  role: 'member' | 'announcer';
  can_talk: boolean;
}

export interface SessionParticipant {
  endpoint_id: string;
  endpoint_name: string;
  muted: boolean;
  joined_at: string;
  left_at: string | null;
}

export interface DirectoryUser {
  id: string;
  name: string;
  extension: string;
  enabled: boolean;
  siprec_enabled: boolean;
  group_count?: number; // list only
  key_count?: number;
}

export interface ArchiveTransfer { type: 'local' | 'scp'; path: string; host?: string; user?: string; port?: number; key_path?: string }

export interface Settings {
  siprec_srs_uri: string | null;
  transcript_retention_days: number;
  archive_enabled: boolean;          // #28
  archive_transfer: ArchiveTransfer;
  summaries_enabled: boolean;        // #29
  ollama_url: string;
  ollama_model: string;
  shift_starts: string[];
  shift_timezone: string;
  shift_names: Record<string, string>;
  backup_recipient: string | null;   // age public key (#33)
  archive_last_error: { group: string; message: string; at: string } | null; // read-only: last failed archive run (#104)
}

export interface CertInfo {
  subject: string; issuer: string; names: string[]; valid_from: string; valid_to: string; fingerprint256: string; self_issued: boolean;
}

export interface ConversationLine {
  kind: 'said' | 'typed'; id: string; at: string; group: string; group_name: string;
  extension: string; name: string | null; text: string;
}
export interface ShiftSummary {
  id: string; group_name: string; dial_code: string; shift_start: string; shift_end: string; label: string;
  summary: string; line_count: number; partial: boolean; current: boolean; created_at: string;
}
export interface ConversationFilters { group?: string; person?: string; from?: string; to?: string; q?: string; kind?: string }
const qs = (f: object) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  return p.toString();
};

export interface ConfigWarning {
  id: string;
  level: 'problem' | 'check' | 'ok' | 'not_checked';
  title: string;
  detail: string;
  fix: string;
  setting: string;
}

export interface SystemHealth {
  timestamp: string;
  backend: { uptime_seconds: number; uptime_human: string; memory_mb: number; memory_total_mb: number; node_version: string };
  host: { hostname: string; platform: string; arch: string };
  system: {
    cpu_pct: number; cpu_count: number;
    mem_used_mb: number; mem_total_mb: number; mem_free_mb: number; mem_used_pct: number;
    disk_used_mb: number; disk_total_mb: number; disk_free_mb: number; disk_used_pct: number;
  };
  endpoints: { id: string; name: string; aor: string; status: string; last_seen_at: string | null; last_error: string | null; last_latency_ms: number | null }[];
  pbx_core: { reachable: boolean; registrations?: number; calls?: number; error?: string };
  database: {
    size: string; active_queries: number;
    table_sizes: { table: string; size: string; rows: number; rows_exact: boolean }[];
  };
}

export interface AuditLogEntry {
  id: number;
  event_time: string;
  actor: string | null;
  entity_type: string;
  entity_id: string;
  action: string;
  before_state: Record<string, unknown> | null;
  after_state: Record<string, unknown> | null;
  metadata: Record<string, unknown> | null;
  source_ip: string | null;
  actor_name: string | null;  // intercom-client user, by extension
  entity_name: string | null; // the person or group it's about
}

export interface ContainerLogs {
  lines: string[];
  errors: string[];
  service: string;
}

// External control clients (issue #8): Companion/Stream Deck tokens. The
// secret is returned only by issueControlClient(), never by list.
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

export interface BackupInfo {
  db_size: string;
  counts: { endpoints: number; groups: number; directory_users: number; sessions: number; audit_log: number };
}

export interface DbStatsTable {
  table: string;
  size: string;
  size_bytes: number;
  rows: number;
  dead_rows: number;
  last_vacuum: string | null;
  last_autovacuum: string | null;
  last_analyze: string | null;
}

export interface DbStats {
  tables: DbStatsTable[];
  db_size: string;
  db_size_bytes: number;
}

export interface LiveRegistration {
  extension: string;
  name: string | null;
  transport: string;
  mediaMode: 'plain' | 'webrtc';
  expiresAt: string;
}

export interface LiveCall {
  callId: string;
  kind: 'direct' | 'group';
  from: string;
  fromName: string;
  to: string;
  toName: string;
  startedAt: string;
  recording?: boolean;
  muted?: { by: string; at: string } | null; // group calls: muted from the console (issue #9)
}

export interface LiveTalking { group: string; extension: string }

export interface DirectoryUserButton {
  id: string;
  directory_user_id: string;
  button_type: 'direct' | 'group';
  target_extension: string | null;
  target_group_id: string | null;
  target_group_name: string | null;
  target_group_dial_code: string | null;
  label: string | null;
  sort_order: number;
}

let token: string | null = localStorage.getItem('intercom_token');

function setToken(t: string | null) {
  token = t;
  if (t) localStorage.setItem('intercom_token', t);
  else localStorage.removeItem('intercom_token');
}

async function req<T>(path: string, opts: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Parley-Request': '1' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const resp = await fetch(`${BASE}${path}`, { ...opts, headers: { ...headers, ...(opts.headers as Record<string, string> | undefined) } });
  if (!resp.ok) {
    const body = await resp.json().catch(() => ({}));
    throw new Error(body.error || `HTTP ${resp.status}`);
  }
  if (resp.status === 204) return undefined as T;
  return resp.json() as Promise<T>;
}

export type PurgeableTable = 'audit_log' | 'intercom_sessions' | 'intercom_transcript_lines' | 'intercom_chat_messages';

export const api = {
  async login(email: string, password: string) {
    const out = await req<{ token: string; user: SessionUser }>('/auth/login', {
      method: 'POST', body: JSON.stringify({ email, password }),
    });
    setToken(out.token);
    return out.user;
  },
  async me() {
    return req<{ user: SessionUser }>('/auth/me').then(r => r.user);
  },
  changePassword(currentPassword: string, newPassword: string) {
    return req<{ ok: boolean }>('/auth/change-password', { method: 'POST', body: JSON.stringify({ currentPassword, newPassword }) });
  },
  logout() {
    setToken(null);
    return req('/auth/logout', { method: 'POST' }).catch(() => {});
  },
  isLoggedIn() { return !!token; },

  listEndpoints() { return req<Endpoint[]>('/endpoints'); },
  createEndpoint(body: Partial<Endpoint>) {
    return req<Endpoint>('/endpoints', { method: 'POST', body: JSON.stringify(body) });
  },
  pollHealth() { return req('/endpoints/poll', { method: 'POST' }); },
  endpointHealthLog(id: string) {
    return req<{ status: string; latency_ms: number | null; error_message: string | null; checked_at: string }[]>(
      `/endpoints/${id}/health`);
  },

  endSession(id: string, reason?: string) {
    return req(`/intercom/sessions/${id}/end`, { method: 'POST', body: JSON.stringify({ reason }) });
  },
  setPtt(sessionId: string, endpointId: string, muted: boolean) {
    return req(`/intercom/sessions/${sessionId}/ptt`, {
      method: 'POST', body: JSON.stringify({ endpointId, muted }),
    });
  },
  listSessions() { return req<IntercomSession[]>('/intercom/sessions'); },
  setMute(group: string, extension: string, muted: boolean) {
    return req<{ ok: boolean; applied: number }>('/live/mute', { method: 'POST', body: JSON.stringify({ group, extension, muted }) });
  },
  listBulkMutes() { return req<BulkMuteState[]>('/live/mute-all'); },
  muteEveryoneBut(group: string, except: string[]) {
    return req<{ ok: boolean; targets: string[]; spared: string[]; saved: number; failed: string[] }>('/live/mute-all', {
      method: 'POST', body: JSON.stringify({ group, except }),
    });
  },
  undoBulkMute(group: string) {
    return req<{ ok: boolean; targets: string[]; spared: string[]; restored: number; failed: string[] }>('/live/mute-all/undo', {
      method: 'POST', body: JSON.stringify({ group }),
    });
  },
  /** Live status pushed whenever it changes (issue #12). */
  liveStream(onData: (s: { registrations: LiveRegistration[]; calls: LiveCall[]; talking?: LiveTalking[] }) => void, signal: AbortSignal) {
    if (!token) return Promise.reject(new Error('not logged in'));
    return readStream<{ registrations: LiveRegistration[]; calls: LiveCall[]; talking?: LiveTalking[] }>(`${BASE}/live/stream`, token, onData, signal);
  },
  getLiveStatus() { return req<{ registrations: LiveRegistration[]; calls: LiveCall[]; talking?: LiveTalking[] }>('/live'); },
  listSessionParticipants(id: string) {
    return req<SessionParticipant[]>(`/intercom/sessions/${id}/participants`);
  },

  listGroups() { return req<Group[]>('/groups'); },
  createGroup(body: { name: string; description?: string; mode?: 'talkback' | 'announce'; ptt_default?: boolean; dial_code?: string }) {
    return req<Group>('/groups', { method: 'POST', body: JSON.stringify(body) });
  },
  retentionDefault() { return req<{ days: number }>('/groups/retention-default'); },
  updateGroup(id: string, body: Partial<{ name: string; description: string; mode: 'talkback' | 'announce'; ptt_default: boolean; dial_code: string; transcribe_enabled: boolean; chat_enabled: boolean; keep_days: number | null }>) {
    return req<Group>(`/groups/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
  },
  deleteGroup(id: string) {
    return req(`/groups/${id}`, { method: 'DELETE' });
  },
  listGroupHolders(groupId: string) { return req<GroupHolder[]>(`/groups/${groupId}/holders`); },
  setHolderCanTalk(groupId: string, buttonId: string, canTalk: boolean) {
    return req<GroupHolder>(`/groups/${groupId}/holders/${buttonId}`, { method: 'PATCH', body: JSON.stringify({ can_talk: canTalk }) });
  },
  setHolderModerator(groupId: string, buttonId: string, canModerate: boolean) {
    return req<GroupHolder>(`/groups/${groupId}/holders/${buttonId}`, { method: 'PATCH', body: JSON.stringify({ can_moderate: canModerate }) });
  },
  listGroupMembers(groupId: string) { return req<GroupMember[]>(`/groups/${groupId}/members`); },
  addGroupMember(groupId: string, endpointId: string, role: 'member' | 'announcer' = 'member', canTalk = true) {
    return req<GroupMember>(`/groups/${groupId}/members`, {
      method: 'POST', body: JSON.stringify({ endpointId, role, canTalk }),
    });
  },
  removeGroupMember(groupId: string, endpointId: string) {
    return req(`/groups/${groupId}/members/${endpointId}`, { method: 'DELETE' });
  },
  startGroup(groupId: string) {
    return req<{ sessionId: string }>(`/intercom/groups/${groupId}/start`, { method: 'POST' });
  },

  listDirectoryUsers() { return req<DirectoryUser[]>('/directory-users'); },
  createDirectoryUser(body: { name: string; extension: string; password: string }) {
    return req<DirectoryUser>('/directory-users', { method: 'POST', body: JSON.stringify(body) });
  },
  updateDirectoryUser(id: string, body: Partial<{ name: string; extension: string; enabled: boolean; siprec_enabled: boolean }>) {
    return req<DirectoryUser>(`/directory-users/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
  },
  deleteDirectoryUser(id: string) {
    return req(`/directory-users/${id}`, { method: 'DELETE' });
  },
  resetDirectoryUserPassword(id: string, password: string) {
    return req(`/directory-users/${id}/reset-password`, { method: 'POST', body: JSON.stringify({ password }) });
  },
  listDirectoryUserButtons(id: string) { return req<DirectoryUserButton[]>(`/directory-users/${id}/buttons`); },
  addDirectoryUserButton(id: string, body: {
    button_type: 'direct' | 'group'; target_extension?: string; target_group_id?: string; label?: string;
  }) {
    return req<DirectoryUserButton>(`/directory-users/${id}/buttons`, { method: 'POST', body: JSON.stringify(body) });
  },
  removeDirectoryUserButton(id: string, buttonId: string) {
    return req(`/directory-users/${id}/buttons/${buttonId}`, { method: 'DELETE' });
  },

  getSystemHealth() { return req<SystemHealth>('/system/health'); },
  getConfigWarnings() { return req<{ warnings: ConfigWarning[] }>('/system/config-warnings'); },
  getAuditLog(params: { entity_type?: string; actor?: string; from?: string; to?: string; kind?: string; limit?: number; offset?: number } = {}) {
    const p = new URLSearchParams();
    if (params.entity_type) p.set('entity_type', params.entity_type);
    if (params.actor) p.set('actor', params.actor);
    if (params.from) p.set('from', params.from);
    if (params.to) p.set('to', params.to);
    if (params.kind) p.set('kind', params.kind);
    if (params.limit != null) p.set('limit', String(params.limit));
    if (params.offset != null) p.set('offset', String(params.offset));
    return req<{ rows: AuditLogEntry[]; total: number; limit: number; offset: number }>(`/system/audit?${p}`);
  },
  getContainerLogs(service: string, lines = 100) {
    return req<ContainerLogs>(`/system/logs/${service}?lines=${lines}`);
  },

  async downloadBackup() {
    // The app header is required on cookie writes (see requireAppRequestHeader).
    const headers: Record<string, string> = { 'X-Parley-Request': '1' };
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const resp = await fetch(`${BASE}/admin/backup`, { method: 'POST', headers });
    if (!resp.ok) throw new Error(`Backup failed: HTTP ${resp.status}`);
    const blob = await resp.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    // .sql, or .sql.age when it's encrypted to the backup key (#33).
    a.download = /filename="([^"]+)"/.exec(resp.headers.get('Content-Disposition') ?? '')?.[1]
      ?? `parley-backup-${new Date().toISOString().slice(0, 10)}.sql`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    return a.download;
  },
  async restoreBackup(sqlText: string) {
    return req<{ ok: boolean; message: string }>('/admin/restore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: sqlText,
    });
  },
  listControlClients() { return req<ControlClient[]>('/admin/control-clients'); },
  issueControlClient(body: {
    name: string; directoryUserId: string; scopes: string[];
    allowedGroups: string[]; allowedPresets: string[]; days?: number;
  }) {
    return req<{ client: ControlClient; token: string }>('/admin/control-clients', {
      method: 'POST', body: JSON.stringify(body),
    });
  },
  revokeControlClient(id: string) {
    return req<{ ok: boolean }>(`/admin/control-clients/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  getBackupInfo() { return req<BackupInfo>('/admin/backup/info'); },
  getDbStats() { return req<DbStats>('/admin/db/stats'); },
  runVacuum() { return req<{ ok: boolean; message: string }>('/admin/db/vacuum', { method: 'POST' }); },
  getSettings() { return req<Settings>('/settings'); },
  tlsStatus() { return req<{ uploaded: CertInfo | null; serving: CertInfo | null }>('/settings/tls'); },
  uploadTls(cert: string, key: string) { return req<{ uploaded: CertInfo }>('/settings/tls', { method: 'PUT', body: JSON.stringify({ cert, key }) }); },
  removeTls() { return req<void>('/settings/tls', { method: 'DELETE' }); },
  archiveHostKey() { return req<{ host: string | null; port?: number; fingerprints: string[] }>('/settings/archive-host-key'); },
  forgetArchiveHostKey() { return req<void>('/settings/archive-host-key', { method: 'DELETE' }); },
  searchConversations(f: ConversationFilters, offset = 0) {
    return req<{ total: number; lines: ConversationLine[] }>(`/conversations?${qs({ ...f, offset, limit: 100 })}`);
  },
  /** Downloads the matching lines as a file (#27). */
  async exportConversations(f: ConversationFilters, format: 'csv' | 'text') {
    const resp = await fetch(`${BASE}/conversations/export?${qs({ ...f, format })}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (!resp.ok) throw new Error(`Export failed: HTTP ${resp.status}`);
    const name = /filename="([^"]+)"/.exec(resp.headers.get('Content-Disposition') ?? '')?.[1] ?? `parley-conversations.${format === 'csv' ? 'csv' : 'txt'}`;
    const url = URL.createObjectURL(await resp.blob());
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  },
  listSummaries(f: { group?: string; from?: string; to?: string }) {
    return req<{ enabled: boolean; summaries: ShiftSummary[] }>(`/conversations/summaries?${qs(f)}`);
  },
  /** The still-kept lines behind one summary (#42), in the form the model saw. */
  summarySourceLines(id: string) {
    return req<{ lines: string }>(`/conversations/summaries/${encodeURIComponent(id)}/source`);
  },
  summariseNow(group?: string) {
    return req<{ groups: number; shift: string }>('/conversations/summarise', { method: 'POST', body: JSON.stringify({ group }) });
  },
  updateSettings(body: Partial<Settings>) {
    return req<Settings>('/settings', { method: 'PATCH', body: JSON.stringify(body) });
  },
  purgeTable(table: PurgeableTable, days: number) {
    return req<{ ok: boolean; deleted: number; message: string }>('/admin/db/purge', {
      method: 'POST', body: JSON.stringify({ table, days }),
    });
  },
  archiveTables(days: number, transfer: { type: 'scp' | 'sftp' | 'ftp' | 'local'; host?: string; port?: number; user?: string; path: string; key_path?: string }) {
    return req<{ ok: boolean; archive_name: string; size_bytes: number; rows: Record<string, number>; transfer: string }>('/admin/db/archive', {
      method: 'POST', body: JSON.stringify({ days, transfer }),
    });
  },
};
