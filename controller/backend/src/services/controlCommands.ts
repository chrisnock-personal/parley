// src/services/controlCommands.ts
// A control token never places a call: it publishes one small command on the
// directory user's existing intercom-client SSE stream (issue #12). The
// browser's own SIP/WebRTC code does the join/leave/PTT; the server only
// relays an allow-listed command and audits it.
//
// Commands are best effort: a client that isn't connected when the button is
// pressed doesn't get a replay from hours ago. Recent commands are kept for a
// few seconds so a tab that reconnects right away still sees them. An id
// allows the client to ignore duplicates (e.g. two tabs on the same desk).
import * as crypto from 'crypto';

export type NewControlCommand =
  | { kind: 'group_join'; code: string }
  | { kind: 'group_leave'; code: string }
  | { kind: 'preset_trigger'; name: string }
  | { kind: 'ptt'; code: string; held: boolean };

export type ControlCommand = NewControlCommand & { id: string };

export type Send = (json: string, event?: string) => void;
export type CommandSend = (command: ControlCommand) => void;

export const COMMAND_TTL_MS = 10_000;
const subs = new Map<string, Set<CommandSend>>();

// One short queue per user: commands are delivered on publish and again to a
// stream that subscribes within COMMAND_TTL_MS. Delivering the same id twice
// is harmless -the client's handlers are idempotent (join only if idle, leave
// only if joined, PTT down/up is a state, not a toggle).
const recent = new Map<string, { command: ControlCommand; at: number }[]>();

function fresh(userId: string, now: number): { command: ControlCommand; at: number }[] {
  const kept = (recent.get(userId) ?? []).filter((e) => now - e.at < COMMAND_TTL_MS);
  if (kept.length) recent.set(userId, kept); else recent.delete(userId);
  return kept;
}

export function subscribeControl(userId: string, send: CommandSend): () => void {
  let set = subs.get(userId);
  if (!set) { set = new Set(); subs.set(userId, set); }
  set.add(send);
  for (const e of fresh(userId, Date.now())) send(e.command);
  return () => {
    set!.delete(send);
    if (!set!.size) subs.delete(userId);
  };
}

/** Publish a command. Returns how many streams were connected at the time. */
export function publishControlCommand(userId: string, command: NewControlCommand): number {
  const full = { ...command, id: crypto.randomUUID() } as ControlCommand;
  const now = Date.now();
  const queue = fresh(userId, now);
  queue.push({ command: full, at: now });
  if (queue.length > 32) queue.splice(0, queue.length - 32);
  recent.set(userId, queue);
  const listeners = subs.get(userId);
  if (!listeners?.size) return 0;
  for (const send of [...listeners]) {
    try { send(full); } catch { /* that stream is closing; its unsubscribe handles it */ }
  }
  return listeners.size;
}

/** For tests: forget all queues and subscribers. */
export function resetControlCommands(): void {
  subs.clear();
  recent.clear();
}

export function controlSubscriberCount(userId?: string): number {
  if (userId) return subs.get(userId)?.size ?? 0;
  return [...subs.values()].reduce((n, s) => n + s.size, 0);
}
