// Restores a plain-SQL database dump (as written by pg_dump in plain format)
// through the database driver, one statement at a time, inside a single
// transaction. No external client program is started, so the dump text is
// only ever sent to the server as SQL and COPY data.
//
// Lines that psql would treat as client commands (starting with a backslash
// outside quoted text) are refused, except the two markers current pg_dump
// writes for itself (\restrict and \unrestrict), which carry no meaning here.
import { Client } from 'pg';
import { from as copyFrom } from 'pg-copy-streams';
import config from '../config';
import { pgSslOptions } from '../db/pool';

export type DumpItem =
  | { kind: 'sql'; text: string }
  | { kind: 'copy'; statement: string; data: string };

const COPY_FROM_STDIN = /^COPY\s.*\sFROM\s+stdin\s*;\s*$/i;
const CLIENT_MARKER = /^\\(un)?restrict\b/;

type LexState = 'normal' | 'line' | 'block' | 'single' | 'estring' | 'double' | 'dollar';

// Splits a plain dump into SQL chunks and COPY blocks. Pure: it never touches
// the database, so a malformed dump is rejected before anything runs.
export function parsePlainDump(dump: string): DumpItem[] {
  const items: DumpItem[] = [];
  const n = dump.length;
  let state: LexState = 'normal';
  let tag = '';
  let depth = 0;
  let pos = 0;
  let sqlStart = 0;
  let lineChecked = -1;

  const flushSql = (end: number) => {
    const text = dump.slice(sqlStart, end);
    if (text.trim() !== '') items.push({ kind: 'sql', text });
  };

  while (pos < n) {
    const c = dump[pos];

    // Line-start checks run only outside quoted text and comments.
    if (state === 'normal' && pos !== lineChecked && (pos === 0 || dump[pos - 1] === '\n')) {
      lineChecked = pos;
      const eol = dump.indexOf('\n', pos);
      const end = eol === -1 ? n : eol;
      const line = dump.slice(pos, end).replace(/\r$/, '');

      if (line.startsWith('\\')) {
        if (!CLIENT_MARKER.test(line)) {
          throw new Error('The backup contains a client command line (starts with a backslash). Only plain SQL dumps can be restored.');
        }
        flushSql(pos);
        pos = end;
        sqlStart = end;
        continue;
      }

      if (COPY_FROM_STDIN.test(line)) {
        flushSql(pos);
        const statement = line.replace(/\s*;\s*$/, '');
        const dataStart = end + 1;
        let p = dataStart;
        let terminated = false;
        while (p <= n) {
          const e2 = dump.indexOf('\n', p);
          const stop = e2 === -1 ? n : e2;
          const row = dump.slice(p, stop).replace(/\r$/, '');
          if (row === '\\.') {
            items.push({ kind: 'copy', statement, data: dump.slice(dataStart, p) });
            pos = stop;
            sqlStart = stop;
            terminated = true;
            break;
          }
          if (e2 === -1) break;
          p = e2 + 1;
        }
        if (!terminated) throw new Error('A COPY block in the backup is not closed.');
        continue;
      }
    }

    switch (state) {
      case 'normal': {
        if (c === '-' && dump[pos + 1] === '-') { state = 'line'; pos += 2; continue; }
        if (c === '/' && dump[pos + 1] === '*') { state = 'block'; depth = 1; pos += 2; continue; }
        if (c === "'") {
          const prev = dump[pos - 1];
          const before = dump[pos - 2];
          const escapeString = (prev === 'E' || prev === 'e') && !(before !== undefined && /[A-Za-z0-9_$]/.test(before));
          state = escapeString ? 'estring' : 'single';
          pos++;
          continue;
        }
        if (c === '"') { state = 'double'; pos++; continue; }
        if (c === '$' && !(pos > 0 && /[A-Za-z0-9_$]/.test(dump[pos - 1]))) {
          const re = /\$([A-Za-z_][A-Za-z0-9_]*)?\$/y;
          re.lastIndex = pos;
          const m = re.exec(dump);
          if (m) { state = 'dollar'; tag = m[0]; pos += m[0].length; continue; }
        }
        pos++;
        continue;
      }
      case 'line':
        if (c === '\n') state = 'normal';
        pos++;
        continue;
      case 'block':
        if (c === '/' && dump[pos + 1] === '*') { depth++; pos += 2; continue; }
        if (c === '*' && dump[pos + 1] === '/') {
          depth--;
          pos += 2;
          if (depth === 0) state = 'normal';
          continue;
        }
        pos++;
        continue;
      case 'single':
        if (c === "'") {
          if (dump[pos + 1] === "'") { pos += 2; continue; }
          state = 'normal';
        }
        pos++;
        continue;
      case 'estring':
        if (c === '\\') { pos += 2; continue; }
        if (c === "'") {
          if (dump[pos + 1] === "'") { pos += 2; continue; }
          state = 'normal';
        }
        pos++;
        continue;
      case 'double':
        if (c === '"') {
          if (dump[pos + 1] === '"') { pos += 2; continue; }
          state = 'normal';
        }
        pos++;
        continue;
      case 'dollar':
        if (dump.startsWith(tag, pos)) { pos += tag.length; state = 'normal'; continue; }
        pos++;
        continue;
    }
  }

  if (state !== 'normal' && state !== 'line') {
    throw new Error('The backup ends inside a quoted or commented section.');
  }
  flushSql(n);
  return items;
}

// Flags for the backup written by /admin/backup. The DROP lines make the dump
// restorable into the running app, which already has the schema.
export const PG_DUMP_FLAGS = ['--clean', '--if-exists'];

export interface RestoreClient {
  query(text: string): Promise<{ command?: string; rows?: Record<string, unknown>[] }>;
  copyIn(statement: string, data: string): Promise<void>;
}

const NOT_EMPTY_MESSAGE =
  'This backup was made without the clear-first lines, so it can only be restored into an empty database. ' +
  'Nothing was changed. Make a new backup from this version (it includes them), or restore into an empty database.';

// pg_dump always ends a plain dump with this line. A file cut short between
// statements has no such line and is refused before anything runs (#98).
export const DUMP_END_LINE = '-- PostgreSQL database dump complete';
// pg_dump ends a plain dump with the marker line, then '--' comment lines and, in newer
// releases, an '\unrestrict <token>' line. Anything else after the marker is not expected.
export function requireCompleteDump(dump: string): void {
  const lines = dump.split('\n').map((l) => l.replace(/\r$/, ''));
  let marker = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].trim() === DUMP_END_LINE) { marker = i; break; }
  }
  const trailerOk = marker !== -1 && lines.slice(marker + 1).every((l) => {
    const t = l.trim();
    return t === '' || t.startsWith('--') || /^\\unrestrict\s/.test(t);
  });
  if (!trailerOk) {
    throw new Error('The backup is incomplete: its end-of-dump line is missing, so the file was cut short. Nothing was changed.');
  }
}

// A full dump (creates tables) without DROP lines fails on a used database.
export function needsEmptyDatabase(items: DumpItem[]): boolean {
  const sql = items.filter((i): i is { kind: 'sql'; text: string } => i.kind === 'sql').map((i) => i.text).join('\n');
  return /\bCREATE TABLE\b/.test(sql) && !/\bDROP TABLE IF EXISTS\b/.test(sql);
}

// Runs a plain dump inside one transaction. Any failure rolls everything back.
export async function restorePlainDump(dump: string, client: RestoreClient): Promise<void> {
  const items = parsePlainDump(dump);
  requireCompleteDump(dump);
  if (needsEmptyDatabase(items)) {
    const check = await client.query(
      "SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'"
    );
    const existing = Number(check.rows?.[0]?.n ?? 0);
    if (existing > 0) throw new Error(NOT_EMPTY_MESSAGE);
  }
  await client.query('BEGIN');
  try {
    for (const item of items) {
      if (item.kind === 'sql') await client.query(item.text);
      else await client.copyIn(item.statement, item.data);
    }
    const done = await client.query('COMMIT');
    // An aborted transaction answers COMMIT with ROLLBACK instead of an error.
    if (done.command !== 'COMMIT') throw new Error('The restore was rolled back by the database.');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    const reason = e instanceof Error ? e.message : String(e);
    // Everything is one transaction: a single clashing statement undoes the whole file.
    throw new Error(`The restore failed and was rolled back, so nothing was changed. Database error: ${reason}`);
  }
}

// Opens one dedicated connection with the app's database settings and restores into it.
export async function restoreDumpToDatabase(dump: string): Promise<void> {
  const client = new Client({
    host: config.pgHost,
    port: config.pgPort,
    user: config.pgUser,
    password: config.pgPassword,
    database: config.pgDatabase,
    ssl: pgSslOptions(),
  });
  await client.connect();
  try {
    await restorePlainDump(dump, {
      query: (text) => client.query(text) as unknown as Promise<{ command?: string }>,
      copyIn: (statement, data) => new Promise<void>((resolve, reject) => {
        const stream = client.query(copyFrom(statement));
        stream.on('error', reject);
        stream.on('finish', () => resolve());
        stream.end(data);
      }),
    });
  } finally {
    await client.end().catch(() => undefined);
  }
}
