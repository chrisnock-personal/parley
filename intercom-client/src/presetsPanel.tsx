// Presets settings (issue #8): save the groups you're in as a named preset,
// apply one to join its groups, delete one. Lives in the profile menu.
import { useState } from 'react';
import { Preset, makePreset, newPresetId, PRESET_NAME_MAX, presetPlan } from './presets';

export function PresetsSettings({ presets, groups, joined, canJoin, onChange, onApply }: {
  presets: Preset[];
  groups: { code: string; name: string }[];
  joined: string[];
  canJoin: boolean;
  onChange: (presets: Preset[]) => void;
  onApply: (p: Preset) => void;
}) {
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const onButtons = groups.map((g) => g.code);

  const save = () => {
    const made = makePreset(name, joined, newPresetId());
    if (typeof made === 'string') { setError(made); return; }
    onChange([...presets, made]);
    setName('');
    setError(null);
  };

  return (
    <div className="ra-settings kb-settings">
      <div className="ra-settings-head">Presets</div>
      <div className="dim ra-help">
        Saved on this device. Apply joins the groups in a preset you aren't in yet and leaves the others alone.
      </div>
      {presets.length === 0 && <div className="dim ra-help">No presets yet.</div>}
      {presets.map((p) => {
        const plan = presetPlan(p, onButtons, joined);
        return (
          <div key={p.id} className="kb-row">
            <span className="kb-what">
              {p.name} <span className="dim">({p.codes.length - plan.missing.length} of {p.codes.length} on your buttons)</span>
            </span>
            <button className="kb-key" disabled={!canJoin || plan.join.length === 0}
              onClick={() => onApply(p)} aria-label={`Apply preset ${p.name}`}>
              {plan.join.length === 0 ? 'joined' : 'Apply'}
            </button>
            <button className="link-btn" onClick={() => onChange(presets.filter((x) => x.id !== p.id))}
              aria-label={`Delete preset ${p.name}`}>Delete</button>
          </div>
        );
      })}
      <div className="kb-row">
        <input className="kb-what" type="text" value={name} maxLength={PRESET_NAME_MAX} placeholder="Name, e.g. Show"
          aria-label="Preset name" onChange={(e) => { setName(e.target.value); setError(null); }} />
        <button className="kb-key" disabled={joined.length === 0} onClick={save}>Save joined groups</button>
      </div>
      {error && <div className="dim ra-help" role="alert">{error}</div>}
    </div>
  );
}
