// LivePage.tsx -what's happening right now: totals, each group in use with
// who's in it and who's talking, direct calls, and everyone's online state.
// From pbx-core's in-memory state (via /live), polled by App. Also the one
// "mute everyone but…" action and its one-step Undo (issue #24).
import { useCallback, useEffect, useState } from 'react';
import { api, BulkMuteState, DirectoryUser, Group, GroupHolder, LiveCall, LiveRegistration, LiveTalking } from './api';
import { Avatar, since } from './ui';

export default function LivePage({ users, groups, registrations, calls, talking, liveError, onOpenPerson, canEdit, onChanged, onError }: {
  users: DirectoryUser[]; groups: Group[]; registrations: LiveRegistration[]; calls: LiveCall[]; talking: LiveTalking[];
  liveError: string | null; onOpenPerson: (id: string) => void;
  canEdit: boolean; onChanged: () => void; onError: (m: string) => void;
}) {
  // Groups opened to show their people (and the Mute buttons, issue #9).
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const toggleOpen = (code: string) => setOpen((s) => { const n = new Set(s); if (n.has(code)) n.delete(code); else n.add(code); return n; });
  const mute = async (code: string, ext: string, muted: boolean) => {
    setBusy(`${code}/${ext}`);
    try { await api.setMute(code, ext, muted); onChanged(); } catch (e) { onError((e as Error).message); } finally { setBusy(null); }
  };

  // Bulk mute state lives in the controller, so Undo still works after a
  // page reload or a pbx-core restart.
  const [bulk, setBulk] = useState<BulkMuteState[]>([]);
  const [picking, setPicking] = useState<string | null>(null);
  const [holders, setHolders] = useState<GroupHolder[]>([]);
  const [excepted, setExcepted] = useState<Set<string>>(() => new Set());
  const refreshBulk = useCallback(() => {
    api.listBulkMutes().then(setBulk).catch((e) => onError((e as Error).message));
  }, [onError]);
  useEffect(refreshBulk, [refreshBulk]);

  const activeBulk = (code: string) => bulk.find((b) => b.group === code);
  const openPicker = async (g: Group) => {
    setPicking(g.dial_code);
    setHolders([]);
    setExcepted(new Set());
    try { setHolders(await api.listGroupHolders(g.id)); }
    catch (e) { onError((e as Error).message); setPicking(null); }
  };
  const toggleExcepted = (ext: string) => setExcepted((s) => {
    const n = new Set(s);
    if (n.has(ext)) n.delete(ext); else n.add(ext);
    return n;
  });
  const applyBulk = async (code: string) => {
    setBusy(`bulk/${code}`);
    try {
      const r = await api.muteEveryoneBut(code, [...excepted]);
      if (r.failed.length) onError(`Muted ${r.targets.length} people, but pbx-core refused ${r.failed.length}. The saved mutes will apply on its next sync.`);
      setPicking(null);
      refreshBulk();
      onChanged();
    } catch (e) { onError((e as Error).message); } finally { setBusy(null); }
  };
  const undoBulk = async (code: string) => {
    setBusy(`bulk/${code}`);
    try {
      const r = await api.undoBulkMute(code);
      if (r.failed.length) onError(`Restored ${r.restored} mutes, but pbx-core refused ${r.failed.length}.`);
      refreshBulk();
      onChanged();
    } catch (e) { onError((e as Error).message); } finally { setBusy(null); }
  };

  const [, setTick] = useState(0);
  useEffect(() => { const t = window.setInterval(() => setTick((x) => x + 1), 1000); return () => window.clearInterval(t); }, []);

  const online = new Set(registrations.map((r) => r.extension));
  const groupCalls = calls.filter((c) => c.kind === 'group');
  const directCalls = calls.filter((c) => c.kind === 'direct');
  const inUse = groups.map((g) => ({ g, members: groupCalls.filter((c) => c.to === g.dial_code) })).filter((x) => x.members.length);
  const quiet = !inUse.length && !directCalls.length;
  const recorded = calls.filter((c) => c.recording).length;
  const talkingIn = (code: string) => talking.filter((t) => t.group === code).map((t) => t.extension);
  const nameOf = (ext: string) => users.find((u) => u.extension === ext)?.name ?? ext;
  // Online people first, then by name.
  const people = [...users].sort((a, b) => Number(online.has(b.extension)) - Number(online.has(a.extension)) || a.name.localeCompare(b.name));

  return (
    <div className="c-page">
      <div className="c-page-head">
        <h1>Live</h1>
        <span className="c-mono">{liveError ? '' : 'updates every few seconds'}</span>
      </div>
      {liveError && (
        <div className="c-status-bar" role="status">
          <span className="c-status-word">Down</span>
          <span>Can't reach the SIP core. Calls cannot be placed until it is back. <span className="c-mono">({liveError})</span></span>
        </div>
      )}

      <div className="c-stats">
        <div className="c-card c-stat"><b>{users.filter((u) => online.has(u.extension)).length}<small> / {users.length}</small></b><span>people online</span></div>
        <div className="c-card c-stat"><b>{inUse.length}</b><span>{inUse.length === 1 ? 'group in use' : 'groups in use'}</span></div>
        <div className="c-card c-stat"><b>{directCalls.length}</b><span>{directCalls.length === 1 ? 'direct call' : 'direct calls'}</span></div>
        <div className="c-card c-stat"><b className={recorded ? 'rec' : ''}>{recorded}</b><span>being recorded</span></div>
      </div>

      <div className="c-live-grid">
        <div className="c-col">
          {quiet && (
            <section className="c-card">
              <h2 className="c-h2">Calls in progress</h2>
              <div className="c-quiet">
                <div>Groups in use: no group calls right now.</div>
                <div>Direct calls: none right now.</div>
              </div>
            </section>
          )}

          {!quiet && <section className="c-card">
            <h2 className="c-h2">Groups in use</h2>
            {inUse.map(({ g, members }) => {
              const talkers = talkingIn(g.dial_code);
              const mutedCount = members.filter((m) => m.muted).length;
              const isOpen = open.has(g.dial_code);
              return (
                <div key={g.id}>
                <div className="c-live-row">
                  <div className="c-grow">
                    <div><strong>{g.name}</strong> <span className="c-mono">*8{g.dial_code}</span></div>
                    <div className="c-tags">
                      {members.some((m) => m.recording) && <span className="c-tag rec">● REC</span>}
                      {g.transcribe_enabled && <span className="c-tag">Transcribed</span>}
                      {g.chat_enabled && <span className="c-tag">Chat</span>}
                    </div>
                  </div>
                  <span className="c-stack">
                    {members.map((m) => <Avatar key={m.callId} name={m.fromName} id={m.from} talking={talkers.includes(m.from)} />)}
                  </span>
                  <span className="c-mono c-live-note">{members.length} in{talkers.length ? ` · ${talkers.map(nameOf).join(', ')} talking` : ''}{mutedCount ? ` · ${mutedCount} muted` : ''}</span>
                  <button className="c-btn small" aria-expanded={isOpen} onClick={() => toggleOpen(g.dial_code)}>{isOpen ? 'Hide people' : 'People'}</button>
                </div>
                {isOpen && (
                  <div className="c-live-members">
                    {members.map((m) => {
                      const k = `${g.dial_code}/${m.from}`;
                      const talkingNow = talkers.includes(m.from);
                      return (
                        <div key={m.callId} className={`c-live-member${m.muted ? ' muted' : ''}`}>
                          <Avatar name={m.fromName} id={m.from} talking={talkingNow} />
                          <span className="c-grow">{m.fromName}{' '}
                            {m.muted
                              ? <span className="c-muted-note">muted by {m.muted.by} · {since(m.muted.at)}</span>
                              : <span className="c-mono">{talkingNow ? 'talking' : `${m.from} · ${since(m.startedAt)}`}</span>}
                          </span>
                          <button className={`c-btn small${m.muted ? ' danger' : ''}`} disabled={!canEdit || busy === k}
                            title={canEdit ? undefined : 'Editors and admins only'}
                            onClick={() => void mute(g.dial_code, m.from, !m.muted)}>{m.muted ? 'Unmute' : 'Mute'}</button>
                        </div>
                      );
                    })}
                    <p className="c-help c-live-help">Muted people still hear the group, and stay muted if they leave and rejoin, until someone unmutes them. Recorded in the audit log.</p>
                  </div>
                )}
                </div>
              );
            })}
            {!inUse.length && <div className="c-empty">No group calls right now.</div>}
          </section>}

          <section className="c-card c-bulk-card">
            <h2 className="c-h2">Mute others</h2>
            <p className="c-help">Pick the people who keep talking in a group; everyone else is muted in one step. Undo puts back whoever was already muted before.</p>
            {groups.map((g) => {
              const active = activeBulk(g.dial_code);
              const pickingThis = picking === g.dial_code;
              return (
                <div key={g.id}>
                  <div className="c-live-row c-bulk-row">
                    <div className="c-grow">
                      <strong>{g.name}</strong> <span className="c-mono">*8{g.dial_code}</span>
                      {active && <div className="c-muted-note">Everyone muted except {active.except.length ? active.except.map(nameOf).join(', ') : 'nobody'} · {active.count} muted by {active.by}</div>}
                    </div>
                    {active
                      ? <button className="c-btn small danger" disabled={!canEdit || busy === `bulk/${g.dial_code}`}
                          title={canEdit ? `Undo: restore the mutes from ${since(active.at)}` : 'Editors and admins only'}
                          onClick={() => void undoBulk(g.dial_code)}>Undo bulk mute</button>
                      : <button className="c-btn small" disabled={!canEdit || !!picking}
                          title={canEdit ? undefined : 'Editors and admins only'}
                          onClick={() => void openPicker(g)}>Mute others</button>}
                  </div>
                  {pickingThis && (
                    <div className="c-live-members c-bulk-picker">
                      {holders.length
                        ? holders.map((h) => (
                          <label key={h.button_id} className="c-bulk-person">
                            <input type="checkbox" checked={excepted.has(h.extension)} onChange={() => toggleExcepted(h.extension)} />
                            <Avatar name={h.name} id={h.extension} size={22} />{h.name} <span className="c-mono">{h.extension}</span>
                          </label>
                        ))
                        : <span className="c-help">Nobody has this group yet.</span>}
                      <div className="c-actions">
                        <button className="c-btn small primary" disabled={busy === `bulk/${g.dial_code}`}
                          onClick={() => void applyBulk(g.dial_code)}>{busy === `bulk/${g.dial_code}` ? 'Muting…' : 'Mute the others'}</button>
                        <button className="c-btn small" onClick={() => setPicking(null)}>Cancel</button>
                      </div>
                      <p className="c-help">Checked people keep talking. Saved in the audit log, and undone in one step from here.</p>
                    </div>
                  )}
                </div>
              );
            })}
            {!groups.length && <div className="c-empty">No groups yet.</div>}
          </section>

          {!quiet && <section className="c-card">
            <h2 className="c-h2">Direct calls</h2>
            {directCalls.map((c) => (
              <div key={c.callId} className="c-live-row">
                <Avatar name={c.fromName} id={c.from} />
                <span className="c-grow">{c.fromName} <span className="c-mono">{c.from}</span> → {c.toName} <span className="c-mono">{c.to}</span></span>
                {c.recording && <span className="c-tag rec">● REC</span>}
                <span className="c-mono">{since(c.startedAt)}</span>
              </div>
            ))}
            {!directCalls.length && <div className="c-empty">No direct calls right now.</div>}
          </section>}
        </div>

        <section className="c-card c-col">
          <h2 className="c-h2">People</h2>
          <div className="c-people-grid">
            {people.map((u) => (
              <button key={u.id} className={`c-person${online.has(u.extension) ? '' : ' off'}`} onClick={() => onOpenPerson(u.id)} title={`Open ${u.name} in People`}>
                <span className="c-person-name">{u.name}</span>
                <span className="c-presence">
                  <span className={`c-dot${online.has(u.extension) ? ' on' : ''}`} aria-hidden="true" />
                  <span className={`c-presence-word${online.has(u.extension) ? ' on' : ''}`}>{online.has(u.extension) ? 'Online' : 'Offline'}</span>
                </span>
                <span className="c-mono">ext {u.extension}</span>
              </button>
            ))}
          </div>
          <p className="c-help">Online means their intercom client's line is registered.</p>
        </section>
      </div>
    </div>
  );
}
