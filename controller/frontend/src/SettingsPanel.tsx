import { useCallback, useEffect, useState } from 'react';
import { api, ArchiveTransfer, CertInfo, ControlClient, DirectoryUser, DirectoryUserButton, Settings } from './api';
import { Switch, confirmAction } from './ui';

// Global settings (admin-only), one card per area: the SIP-REC recording
// server; how long group transcripts and chat are kept (groups can override
// it, #26) and archiving them before they're deleted (#28); and AI shift
// summaries (#29), with optional names for the shifts.
const ZONES: string[] = (() => {
  try { return (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf('timeZone'); }
  catch { return ['UTC', 'Europe/Dublin', 'Europe/London']; }
})();

interface ShiftRow { time: string; name: string }

export default function SettingsPanel({ onError }: { onError: (msg: string) => void }) {
  const [srsUri, setSrsUri] = useState('');
  // GH #103: number boxes keep what is typed and are checked on Save, so a box
  // can be cleared and retyped without jumping to a default.
  const [retentionText, setRetentionText] = useState('365');
  const [portText, setPortText] = useState('22');
  const [archiveOn, setArchiveOn] = useState(false);
  const [transfer, setTransfer] = useState<ArchiveTransfer>({ type: 'local', path: 'transcripts' });
  const [summariesOn, setSummariesOn] = useState(false);
  const [ollamaUrl, setOllamaUrl] = useState('http://host.containers.internal:11434');
  const [ollamaModel, setOllamaModel] = useState('qwen2.5:7b');
  const [shifts, setShifts] = useState<ShiftRow[]>([]);
  const [timezone, setTimezone] = useState('UTC');
  const [recipient, setRecipient] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [lastArchiveError, setLastArchiveError] = useState<Settings['archive_last_error']>(null);

  const apply = (s: Settings) => {
    setLastArchiveError(s.archive_last_error ?? null);
    setSrsUri(s.siprec_srs_uri ?? '');
    setRetentionText(String(s.transcript_retention_days));
    setPortText(String(s.archive_transfer.port ?? 22));
    setArchiveOn(s.archive_enabled);
    setTransfer(s.archive_transfer);
    setSummariesOn(s.summaries_enabled);
    setOllamaUrl(s.ollama_url ?? 'http://host.containers.internal:11434');
    setOllamaModel(s.ollama_model ?? 'qwen2.5:7b');
    setShifts(s.shift_starts.map((time) => ({ time, name: s.shift_names?.[time] ?? '' })));
    setTimezone(s.shift_timezone);
    setRecipient(s.backup_recipient ?? '');
  };
  const load = useCallback(async () => {
    try { apply(await api.getSettings()); } catch (err) { onError((err as Error).message); }
  }, [onError]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { void load(); }, [load]);

  async function save() {
    // GH #103: check the number boxes here, with a message, not on each keystroke.
    const retentionDays = Number(retentionText);
    if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 3650) {
      onError('Keep for must be a whole number of days, 1 to 3650.'); return;
    }
    const port = Number(portText);
    if (transfer.type === 'scp' && (!Number.isInteger(port) || port < 1 || port > 65535)) {
      onError('The SCP port must be a number from 1 to 65535.'); return;
    }
    // GH #102: a row with no time, or two rows with the same time, used to be
    // dropped on Save and reported as saved. Refuse both instead.
    const times = shifts.map((r) => r.time);
    if (times.some((t) => !t)) { onError('Every shift needs a start time. Set it or remove the row.'); return; }
    if (new Set(times).size !== times.length) { onError('Two shifts start at the same time. Give each its own time, or remove one.'); return; }
    const cleanOllamaUrl = ollamaUrl.trim().replace(/\/+$/, '');
    if (!/^https?:\/\/[^\s/]+(\/[^\s]*)?$/.test(cleanOllamaUrl)) {
      onError('Ollama address must be an http:// or https:// address.'); return;
    }
    const cleanOllamaModel = ollamaModel.trim();
    if (!/^[\w.:/-]{1,100}$/.test(cleanOllamaModel)) {
      onError('Summary model must be a model name like qwen2.5:7b.'); return;
    }
    setBusy(true); setMessage(null);
    try {
      const rows = shifts;
      apply(await api.updateSettings({
        siprec_srs_uri: srsUri.trim() || null,
        transcript_retention_days: retentionDays,
        archive_enabled: archiveOn,
        archive_transfer: { ...transfer, port: transfer.type === 'scp' ? port : transfer.port },
        summaries_enabled: summariesOn,
        ollama_url: cleanOllamaUrl,
        ollama_model: cleanOllamaModel,
        shift_starts: rows.map((r) => r.time),
        shift_names: Object.fromEntries(rows.filter((r) => r.name.trim()).map((r) => [r.time, r.name.trim()])),
        shift_timezone: timezone.trim(),
        backup_recipient: recipient.trim() || null,
      }));
      setMessage('Settings saved.');
    } catch (err) { onError((err as Error).message); }
    finally { setBusy(false); }
  }
  const setT = (patch: Partial<ArchiveTransfer>) => setTransfer((t) => ({ ...t, ...patch }));
  const setShift = (i: number, patch: Partial<ShiftRow>) => setShifts((l) => l.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const addShift = () => setShifts((l) => [...l, { time: '12:00', name: '' }]);

  return (
    <div className="c-settings">
      <TlsCard onError={onError} />
      <ControlClientsCard onError={onError} />

      <section className="c-card c-set-card">
        <h2 className="c-set-h">Call recording (SIP-REC)</h2>
        <p className="c-help">
          Every call involving someone with "Record calls" on (People) is copied to this recording server as an
          RFC 7866 SIP-REC session. Leave it empty to turn recording off for everyone. If the server can't be
          reached, calls still go ahead, unrecorded.
        </p>
        <label className="c-field">Recording server URI
          <input value={srsUri} placeholder="sip:srs@10.0.0.5:5060" onChange={(e) => setSrsUri(e.target.value)} />
        </label>
      </section>

      <section className="c-card c-set-card">
        <h2 className="c-set-h">Transcripts and chat</h2>
        <p className="c-help">A working aid for catching up. The recording server keeps the official record.</p>
        <label className="c-field">Keep for, unless a group says otherwise
          <span className="c-set-row">
            <input className="c-mono-input" type="number" min={1} max={3650} value={retentionText} style={{ width: 90 }}
              onChange={(e) => setRetentionText(e.target.value)} />
            <span className="c-set-unit">days</span>
          </span>
        </label>
        {lastArchiveError && (
          <p className="c-help warn" role="alert">
            The last archive run failed at {new Date(lastArchiveError.at).toLocaleString()} for group {lastArchiveError.group}:
            {' '}{lastArchiveError.message}. Nothing has been deleted for that group since; fix the setting and the next run will retry.
          </p>
        )}
        <Switch label="Archive before deleting" checked={archiveOn} onChange={setArchiveOn}
          help="Lines about to be deleted are first written to a dated file per group per day (JSONL). If the archive can't be written, nothing is deleted until it can. Groups set to don't keep aren't archived." />
        {archiveOn && (
          <div className="c-set-indent">
            <div className="c-seg" role="group" aria-label="Archive to">
              <button type="button" className={transfer.type === 'local' ? 'on' : ''} aria-pressed={transfer.type === 'local'} onClick={() => setT({ type: 'local' })}>This server</button>
              <button type="button" className={transfer.type === 'scp' ? 'on' : ''} aria-pressed={transfer.type === 'scp'} onClick={() => setT({ type: 'scp' })}>Another server (SCP)</button>
            </div>
            {transfer.type === 'local' ? (
              <label className="c-field">Folder
                <span className="c-set-row">
                  <span className="c-set-prefix">/var/lib/parley/archive/</span>
                  <input className="c-mono-input" value={transfer.path} placeholder="transcripts" onChange={(e) => setT({ path: e.target.value })} />
                </span>
              </label>
            ) : (
              <>
                <div className="c-set-grid">
                  <label className="c-field">Host<input value={transfer.host ?? ''} onChange={(e) => setT({ host: e.target.value })} /></label>
                  <label className="c-field">User<input value={transfer.user ?? ''} onChange={(e) => setT({ user: e.target.value })} /></label>
                  <label className="c-field">Port<input type="number" value={portText} onChange={(e) => setPortText(e.target.value)} /></label>
                  <label className="c-field">Folder<input className="c-mono-input" value={transfer.path} placeholder="/srv/parley-archive" onChange={(e) => setT({ path: e.target.value })} /></label>
                </div>
                <label className="c-field">SSH key (a path inside the controller container)
                  <input className="c-mono-input" value={transfer.key_path ?? ''} onChange={(e) => setT({ key_path: e.target.value })} />
                </label>
                <HostKey onError={onError} />
              </>
            )}
          </div>
        )}
      </section>

      <section className="c-card c-set-card">
        <h2 className="c-set-h">Encrypt backups and archives</h2>
        <p className="c-help">
          With a backup key, every database backup, Backups archive and transcript archive is encrypted before it's
          downloaded or written anywhere. Parley only gets the public half, so it can make these files but not read
          them: keep the private half somewhere else. Make a pair with <code>age-keygen -o parley-backup.key</code>{' '}
          (it prints the public key), and decrypt with <code>age -d -i parley-backup.key file.age</code>.
        </p>
        <label className="c-field">Backup public key (age)
          <input className="c-mono-input" value={recipient} placeholder="age1… (empty: not encrypted)" onChange={(e) => setRecipient(e.target.value)} />
        </label>
        {!recipient.trim() && <p className="c-help warn">Backups and archives are written unencrypted.</p>}
      </section>

      <section className="c-card c-set-card">
        <h2 className="c-set-h">Shift summaries</h2>
        <Switch label="Summarise each group's shift" checked={summariesOn} onChange={setSummariesOn}
          help="When a shift ends, groups that had something said or typed get a short AI summary (the server's own Ollama, nothing leaves it). Summaries are kept for 365 days, after the lines themselves are gone." />
        <div className="c-set-indent">
          <div className="c-field">Shifts start at
            <div className="c-chips">
              {shifts.map((r, i) => (
                <span key={i} className="c-shift">
                  <input type="time" value={r.time} aria-label="Start time" onChange={(e) => setShift(i, { time: e.target.value })} />
                  <input value={r.name} placeholder="Name" aria-label="Shift name" maxLength={30} onChange={(e) => setShift(i, { name: e.target.value })} />
                  {shifts.length > 1 && (
                    <button type="button" aria-label={`Remove ${r.time}`} onClick={() => setShifts((l) => l.filter((_, j) => j !== i))}>×</button>
                  )}
                </span>
              ))}
              {shifts.length < 12 && <button type="button" className="c-link" onClick={addShift}>+ Add a time</button>}
            </div>
            <span className="c-help">A name is optional: "Day" shows as Day (06:00–14:00).</span>
          </div>
          <label className="c-field">Time zone of those times
            <input value={timezone} list="parley-zones" onChange={(e) => setTimezone(e.target.value)} style={{ maxWidth: 280 }} />
            <datalist id="parley-zones">{ZONES.map((z) => <option key={z} value={z} />)}</datalist>
          </label>
          <div className="c-set-grid">
            <label className="c-field">Ollama address
              <input value={ollamaUrl} placeholder="http://host.containers.internal:11434" spellCheck={false} onChange={(e) => setOllamaUrl(e.target.value)} />
            </label>
            <label className="c-field">Summary model
              <input value={ollamaModel} placeholder="qwen2.5:7b" spellCheck={false} onChange={(e) => setOllamaModel(e.target.value)} />
            </label>
          </div>
        </div>
      </section>

      <div className="c-set-save">
        <button className="c-btn primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save settings'}</button>
        {message && <span className="c-set-saved">{message}</span>}
      </div>
    </div>
  );
}

// External control tokens for Companion / Stream Deck (issue #8). Only the
// four join/leave/preset/PTT actions exist; there is deliberately no mute
// scope here. A token is bound to one desk user and to explicit groups and
// preset names, expires by default in 90 days, and can be revoked at once.
const CONTROL_SCOPE_HELP = [
  { id: 'groups:join', label: 'Join groups', help: 'Press a button to join one of the groups below.' },
  { id: 'groups:leave', label: 'Leave groups', help: 'Press a button to leave one of the groups below.' },
  { id: 'presets:trigger', label: 'Apply presets', help: 'Only the named presets typed below (saved in that browser).' },
  { id: 'ptt', label: 'Push to talk', help: 'Press/hold and release the mic on one of the groups below.' },
];

function ControlClientsCard({ onError }: { onError: (msg: string) => void }) {
  const [clients, setClients] = useState<ControlClient[]>([]);
  const [users, setUsers] = useState<DirectoryUser[]>([]);
  const [buttons, setButtons] = useState<DirectoryUserButton[]>([]);
  const [name, setName] = useState('');
  const [userId, setUserId] = useState('');
  const [scopes, setScopes] = useState<string[]>([]);
  const [groups, setGroups] = useState<string[]>([]);
  const [presetText, setPresetText] = useState('');
  const [daysText, setDaysText] = useState('90');
  const [issued, setIssued] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [all, people] = await Promise.all([api.listControlClients(), api.listDirectoryUsers()]);
      setClients(all);
      setUsers(people.filter((u) => u.enabled));
    } catch (err) { onError((err as Error).message); }
  }, [onError]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    setGroups([]);
    if (!userId) { setButtons([]); return; }
    api.listDirectoryUserButtons(userId)
      .then((all) => setButtons(all.filter((b) => b.button_type === 'group' && b.target_group_dial_code)))
      .catch(() => setButtons([]));
  }, [userId]);

  const toggle = (value: string, list: string[], set: (next: string[]) => void) =>
    set(list.includes(value) ? list.filter((x) => x !== value) : [...list, value]);

  async function issue() {
    // GH #103: the expiry box is checked here, not replaced with a default on each keystroke.
    const days = Number(daysText);
    if (!Number.isInteger(days) || days < 1 || days > 90) { onError('Expires in must be a whole number of days, 1 to 90.'); return; }
    setBusy(true); setIssued(null);
    try {
      const r = await api.issueControlClient({
        name, directoryUserId: userId, scopes, allowedGroups: groups,
        allowedPresets: presetText.split(',').map((s) => s.trim()).filter(Boolean), days,
      });
      setIssued(r.token);
      setName(''); setScopes([]); setGroups([]); setPresetText('');
      await load();
    } catch (err) { onError((err as Error).message); }
    finally { setBusy(false); }
  }

  async function revoke(c: ControlClient) {
    if (!(await confirmAction({ title: `Revoke ${c.name}?`, message: 'Its buttons stop working immediately.', action: `Revoke ${c.name}`, danger: true }))) return;
    try { await api.revokeControlClient(c.id); await load(); }
    catch (err) { onError((err as Error).message); }
  }

  const needsGroups = scopes.some((s) => s === 'groups:join' || s === 'groups:leave' || s === 'ptt');
  return (
    <section className="c-card c-set-card">
      <h2 className="c-set-h">External control (Companion / Stream Deck)</h2>
      <p className="c-help">
        A named token lets an HTTP button ask this person's intercom client to join/leave a group, apply a preset,
        or push to talk. It cannot mute anyone, place a call from the server, or log in to the console. Keep the
        token in Companion's config like a password: it is shown only once. Tokens expire after 90 days by default
        and can be revoked here at any time. LAN only; HTTPS is preferred, plain HTTP is allowed for the control
        path if the panel can't trust the certificate.
      </p>
      {issued && (
        <div className="c-help" role="status">
          <strong>Copy this token now -it won't be shown again:</strong><br />
          <code className="c-mono-input" style={{ display: 'block', wordBreak: 'break-all' }}>{issued}</code>
        </div>
      )}
      <div className="c-set-grid">
        <label className="c-field">Name
          <input value={name} maxLength={60} placeholder="Companion - Desk 1" onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="c-field">Desk user
          <select value={userId} onChange={(e) => setUserId(e.target.value)}>
            <option value="">Choose a person…</option>
            {users.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.extension})</option>)}
          </select>
        </label>
      </div>
      <div className="c-field">Allowed actions
        <div className="c-chips">
          {CONTROL_SCOPE_HELP.map((s) => (
            <label key={s.id} className="c-shift" title={s.help}>
              <input type="checkbox" checked={scopes.includes(s.id)}
                onChange={() => toggle(s.id, scopes, setScopes)} /> {s.label}
            </label>
          ))}
        </div>
      </div>
      {needsGroups && (
        <div className="c-field">Groups this token may touch
          <div className="c-chips">
            {buttons.length === 0 && <span className="c-help">No group buttons on this person yet.</span>}
            {buttons.map((b) => (
              <label key={b.id} className="c-shift">
                <input type="checkbox" checked={groups.includes(b.target_group_dial_code!)}
                  onChange={() => toggle(b.target_group_dial_code!, groups, setGroups)} />
                {b.label || b.target_group_name} ({b.target_group_dial_code})
              </label>
            ))}
          </div>
        </div>
      )}
      {scopes.includes('presets:trigger') && (
        <label className="c-field">Preset names this token may apply (comma separated, saved in that browser)
          <input value={presetText} placeholder="Show, Desk 1" onChange={(e) => setPresetText(e.target.value)} />
        </label>
      )}
      <label className="c-field">Expires in (days, max 90)
        <input type="number" min={1} max={90} value={daysText} style={{ width: 90 }}
          onChange={(e) => setDaysText(e.target.value)} />
      </label>
      <button type="button" className="c-btn primary" disabled={busy || !name.trim() || !userId || !scopes.length}
        onClick={() => void issue()}>{busy ? 'Issuing…' : 'Issue token'}</button>

      {clients.length > 0 && (
        <div className="c-chips">
          {clients.map((c) => (
            <div key={c.id} className="c-shift">
              <span>{c.name} -{c.extension}</span>
              <span className="c-help">{c.scopes.join(', ')}</span>
              <span className="c-help">expires {new Date(c.expires_at).toLocaleDateString()}</span>
              {c.revoked_at || new Date(c.expires_at).getTime() <= Date.now()
                ? <span className="c-help">inactive</span>
                : <button type="button" className="c-link" onClick={() => void revoke(c)}>Revoke</button>}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

// The SCP server's pinned host key (#30), for the saved settings.
function HostKey({ onError }: { onError: (msg: string) => void }) {
  const [info, setInfo] = useState<{ host: string | null; fingerprints: string[] } | null>(null);
  const load = useCallback(() => { api.archiveHostKey().then(setInfo).catch((e) => onError((e as Error).message)); }, [onError]);
  useEffect(() => { load(); }, [load]);
  if (!info?.host) return null;
  const forget = async () => {
    if (!(await confirmAction({ title: `Forget ${info.host}'s host key?`, message: 'The next archive will trust and pin whatever key the server shows then.', action: 'Forget host key', danger: true }))) return;
    try { await api.forgetArchiveHostKey(); load(); } catch (e) { onError((e as Error).message); }
  };
  return (
    <p className="c-help">
      <strong>{info.host}'s host key:</strong>{' '}
      {info.fingerprints.length
        ? <><code>{info.fingerprints.join(', ')}</code> pinned; a different key is refused.{' '}
            <button type="button" className="c-link" onClick={() => void forget()}>Forget it</button></>
        : 'not pinned yet. It\'s pinned the first time Parley sends an archive there.'}
    </p>
  );
}

// Your own HTTPS certificate (#32), saved on its own (not with "Save
// settings"): nginx switches to it within about 10 seconds.
function TlsCard({ onError }: { onError: (msg: string) => void }) {
  const [status, setStatus] = useState<{ uploaded: CertInfo | null; serving: CertInfo | null } | null>(null);
  const [cert, setCert] = useState<{ name: string; text: string } | null>(null);
  const [key, setKey] = useState<{ name: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const load = useCallback(() => { api.tlsStatus().then(setStatus).catch((e) => onError((e as Error).message)); }, [onError]);
  useEffect(() => { load(); }, [load]);
  // After a change, look again once nginx has had time to reload.
  const reloadSoon = () => { window.setTimeout(load, 12_000); window.setTimeout(load, 20_000); };
  const read = (set: (v: { name: string; text: string } | null) => void) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) { set(null); return; }
    f.text().then((text) => set({ name: f.name, text })).catch(() => set(null));
  };
  const upload = async () => {
    if (!cert || !key) return;
    setBusy(true); setNote(null);
    try {
      const r = await api.uploadTls(cert.text, key.text);
      setNote(`Installed ${r.uploaded.names.join(', ') || r.uploaded.subject}. The server switches to it within about 10 seconds; reload this page then.`);
      setCert(null); setKey(null); load(); reloadSoon();
    } catch (e) { onError((e as Error).message); } finally { setBusy(false); }
  };
  const revert = async () => {
    if (!(await confirmAction({ title: "Go back to Parley's own certificate?", message: "Devices that haven't installed Parley's CA will warn again.", action: "Go back to Parley's certificate" }))) return;
    try { await api.removeTls(); setNote("Going back to Parley's own certificate within about 10 seconds."); load(); reloadSoon(); }
    catch (e) { onError((e as Error).message); }
  };
  const s = status?.serving;
  const own = !!(s && status?.uploaded && s.fingerprint256 === status.uploaded.fingerprint256);
  const day = (iso: string) => new Date(iso).toLocaleDateString([], { dateStyle: 'medium' });
  const daysLeft = s ? Math.floor((new Date(s.valid_to).getTime() - Date.now()) / 86_400_000) : 0;
  return (
    <section className="c-card c-set-card">
      <h2 className="c-set-h">HTTPS certificate</h2>
      <p className="c-help">
        The console and the client are served over HTTPS. By default Parley makes its own certificate, signed by its
        own CA, which each device trusts once (download it from <code>/ca.crt</code>). Upload a certificate from your
        own or your company's CA instead, and devices that already trust that CA need nothing more.
      </p>
      {s ? (
        <div className="c-tls-now">
          <div><strong>{own ? 'Your certificate' : "Parley's own certificate"}</strong>{status?.uploaded && !own && <span className="c-help warn"> (yours is uploaded but not served yet)</span>}</div>
          <div className="c-help">{s.names.join(', ') || s.subject}</div>
          <div className="c-help">Issued by {s.issuer.replace(/^CN=/, '')} · expires {day(s.valid_to)}{daysLeft < 30 ? ` (in ${daysLeft} days)` : ''}</div>
          <div className="c-help"><code>{s.fingerprint256}</code></div>
        </div>
      ) : <p className="c-help">Checking what the server is serving…</p>}
      <div className="c-set-grid c-tls-files">
        <label className="c-field">Certificate, with its chain (PEM)
          <input type="file" accept=".pem,.crt,.cer" onChange={read(setCert)} />
        </label>
        <label className="c-field">Private key (PEM, no passphrase)
          <input type="file" accept=".pem,.key" onChange={read(setKey)} />
        </label>
      </div>
      <div className="c-set-save">
        <button className="c-btn" disabled={!cert || !key || busy} onClick={() => void upload()}>{busy ? 'Checking…' : 'Upload and use'}</button>
        {status?.uploaded && <button type="button" className="c-link" onClick={() => void revert()}>Go back to Parley's own</button>}
        {note && <span className="c-set-saved">{note}</span>}
      </div>
    </section>
  );
}
