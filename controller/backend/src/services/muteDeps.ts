// Production wiring for remoteMuteService. Kept out of the routes so the
// console and the intercom client share one DB/transaction/pbx-core setup.
import { query, withTransaction } from '../db/pool';
import * as pbxCore from './pbxCoreService';
import type { MuteDeps, MuteQuery } from './remoteMuteService';

export const muteDeps: MuteDeps = {
  query,
  setMute: pbxCore.setMute,
  listLiveMembers: async (group) => {
    const { calls } = await pbxCore.getLiveStatus();
    const seen = new Set<string>();
    const members: string[] = [];
    for (const c of calls) {
      if (c.kind !== 'group' || c.to !== group) continue;
      const key = c.from.toLowerCase();
      if (seen.has(key)) continue; // one person can have more than one leg
      seen.add(key);
      members.push(c.from);
    }
    return members;
  },
  transaction: <T,>(fn: (q: MuteQuery) => Promise<T>) =>
    withTransaction((client) => fn(((sql, params) => client.query(sql, params)) as MuteQuery)),
};
