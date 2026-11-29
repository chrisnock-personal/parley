// External control commands (issue #8): strict parsing of the `event: control`
// payloads delivered on the intercom client's own authenticated SSE stream.
// The backend only ever sends one of these four shapes; parsing defensively
// here means a bad or future-unknown frame can never drive a call.
export type ControlCommand =
  | { id: string; kind: 'group_join'; code: string }
  | { id: string; kind: 'group_leave'; code: string }
  | { id: string; kind: 'preset_trigger'; name: string }
  | { id: string; kind: 'ptt'; code: string; held: boolean };

function text(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= 40 && !/[\x00-\x1f/\\]/.test(v);
}

export function parseControlCommand(value: unknown): ControlCommand | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const o = value as Record<string, unknown>;
  if (!text(o.id)) return null;
  const keys = Object.keys(o).sort().join(',');
  if (o.kind === 'group_join' && keys === 'code,id,kind' && text(o.code)) {
    return { id: o.id, kind: 'group_join', code: o.code };
  }
  if (o.kind === 'group_leave' && keys === 'code,id,kind' && text(o.code)) {
    return { id: o.id, kind: 'group_leave', code: o.code };
  }
  if (o.kind === 'preset_trigger' && keys === 'id,kind,name' && text(o.name)) {
    return { id: o.id, kind: 'preset_trigger', name: o.name };
  }
  if (o.kind === 'ptt' && keys === 'code,held,id,kind' && text(o.code) && typeof o.held === 'boolean') {
    return { id: o.id, kind: 'ptt', code: o.code, held: o.held };
  }
  return null;
}
