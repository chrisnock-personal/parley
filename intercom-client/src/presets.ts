// Presets (issue #8): a saved set of groups that joins them all in one go.
// Saved per device, like the keyboard shortcuts. Pure logic only (no DOM, no
// React), so it can be tested in Node.

export interface Preset {
  id: string;
  name: string;
  /** Group dial codes, as on the buttons. */
  codes: string[];
}

export const PRESET_NAME_MAX = 40;
const STORE = 'parley-presets';

function isPreset(x: unknown): x is Preset {
  if (!x || typeof x !== 'object') return false;
  const p = x as Record<string, unknown>;
  return typeof p.id === 'string' && typeof p.name === 'string'
    && Array.isArray(p.codes) && p.codes.every((c) => typeof c === 'string');
}

export function loadPresets(): Preset[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(STORE) ?? '[]');
    return Array.isArray(v) ? v.filter(isPreset) : [];
  } catch {
    return [];
  }
}

export function savePresets(list: Preset[]): void {
  try { localStorage.setItem(STORE, JSON.stringify(list)); } catch { /* this session only */ }
}

export function newPresetId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

/** A preset from a name and group codes, or the reason it can't be saved. */
export function makePreset(name: string, codes: string[], id: string): Preset | string {
  const clean = name.trim();
  if (!clean) return 'Give the preset a name.';
  if (clean.length > PRESET_NAME_MAX) return `Keep the name to ${PRESET_NAME_MAX} characters.`;
  const unique = [...new Set(codes)];
  if (unique.length === 0) return 'Join at least one group first.';
  return { id, name: clean, codes: unique };
}

export interface PresetPlan {
  /** Groups to join now: in the preset, on your buttons, not joined yet. */
  join: string[];
  /** Groups in the preset that are no longer on your buttons. */
  missing: string[];
}

/**
 * What applying a preset does. It only joins; groups you're in and that the
 * preset doesn't name are left alone, so a live call is never dropped.
 */
export function presetPlan(preset: Preset, onButtons: string[], joined: string[]): PresetPlan {
  const join: string[] = [];
  const missing: string[] = [];
  for (const code of preset.codes) {
    if (!onButtons.includes(code)) missing.push(code);
    else if (!joined.includes(code)) join.push(code);
  }
  return { join, missing };
}
