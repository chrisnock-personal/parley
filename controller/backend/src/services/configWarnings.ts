// src/services/configWarnings.ts -plain warnings for risky or broken settings
// (#84). Each check returns one warning: problem (breaks calls), check (risky),
// ok, or not_checked (the value could not be read; never shown as ok).
//
// Checks that do not apply to Parley and so are not built: an empty allow list
// (Parley has no network allow list; SIP endpoints authenticate with digest),
// and roles sharing one host (Parley is one compose stack on one host by design,
// and no setting says a role should live elsewhere).

export type WarningLevel = 'problem' | 'check' | 'ok' | 'not_checked';

export interface ConfigWarning {
  id: string;
  level: WarningLevel;
  title: string;
  detail: string;
  fix: string;
  setting: string;   // the setting to open or edit
}

/** Minimum media ports the RTP range should offer (same threshold as CallNest #33). */
export const MIN_MEDIA_PORTS = 200;

const INT = /^\d+$/;

/** Media port range used by rtpengine (RTPENGINE_PORT_MIN..RTPENGINE_PORT_MAX). */
export function mediaPortWarning(env: NodeJS.ProcessEnv = process.env): ConfigWarning {
  const base = { id: 'media-port-range', setting: 'RTPENGINE_PORT_MIN / RTPENGINE_PORT_MAX in .env' };
  const minRaw = env.RTPENGINE_PORT_MIN?.trim();
  const maxRaw = env.RTPENGINE_PORT_MAX?.trim();
  if (!minRaw || !maxRaw) {
    return { ...base, level: 'not_checked', title: 'Media port range not checked',
      detail: 'The controller cannot read the media port range.',
      fix: 'Set RTPENGINE_PORT_MIN and RTPENGINE_PORT_MAX in .env, then restart the stack.' };
  }
  if (!INT.test(minRaw) || !INT.test(maxRaw)) {
    return { ...base, level: 'problem', title: 'Media port range is not a number',
      detail: `The range is "${minRaw}" to "${maxRaw}". Calls cannot get media ports.`,
      fix: 'Set both values to whole port numbers, for example 30000 and 40000.' };
  }
  const min = Number(minRaw);
  const max = Number(maxRaw);
  if (min < 1 || max > 65535 || min > max) {
    return { ...base, level: 'problem', title: 'Media port range is invalid',
      detail: `The range ${min} to ${max} is not usable. Calls cannot get media ports.`,
      fix: 'Use a range inside 1 to 65535 where the first port is lower than the last.' };
  }
  const count = max - min + 1;
  if (count < MIN_MEDIA_PORTS) {
    return { ...base, level: 'check', title: 'Media port range is small',
      detail: `The range has ${count} ports. Each call needs ports for its audio, so a busy time can run out.`,
      fix: `Widen the range to at least ${MIN_MEDIA_PORTS} ports, then restart the stack.` };
  }
  return { ...base, level: 'ok', title: 'Media port range is large enough',
    detail: `The range has ${count} ports.`, fix: 'No action needed.' };
}

export function getConfigWarnings(env: NodeJS.ProcessEnv = process.env): ConfigWarning[] {
  return [mediaPortWarning(env)];
}
