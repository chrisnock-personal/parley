// Feed groups settings (issue #10): which of your groups duck while others
// talk. A per-device choice, saved in this browser like the keyboard shortcuts.
import { FEED_DUCK_FACTOR } from './feeds';

const STORE = 'parley-feed-duck';

export function loadFeedDuck(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(STORE) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function saveFeedDuck(codes: string[]): void {
  try { localStorage.setItem(STORE, JSON.stringify(codes)); } catch { /* this session only */ }
}

export function FeedDuckSettings({ groups, selected, onChange }: {
  groups: { code: string; name: string }[]; selected: string[]; onChange: (codes: string[]) => void;
}) {
  return (
    <div className="ra-settings kb-settings">
      <div className="ra-settings-head">Feed groups</div>
      <div className="dim ra-help">
        Saved on this device. A ticked group drops to {Math.round(FEED_DUCK_FACTOR * 100)}% while anyone
        in another joined group or on a direct call is talking, then comes back up. Good for a programme
        or commentary feed you listen to.
      </div>
      {groups.length === 0 && <div className="dim ra-help">No groups on your buttons.</div>}
      {groups.map((g) => (
        <label key={g.code} className="kb-row">
          <span className="kb-what">{g.name}</span>
          <input type="checkbox" checked={selected.includes(g.code)}
            onChange={(e) => onChange(e.target.checked
              ? [...selected.filter((c) => c !== g.code), g.code]
              : selected.filter((c) => c !== g.code))} />
        </label>
      ))}
    </div>
  );
}
