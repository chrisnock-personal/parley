// Plain-SQL dump restore: how the dump is split and how it is applied.
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import './dumpRestoreEnv';
import { parsePlainDump, restorePlainDump, requireCompleteDump, RestoreClient, PG_DUMP_FLAGS } from '../src/services/dumpRestore';

function fakeClient(opts: { failOn?: string; commitCommand?: string; existingTables?: number } = {}) {
  const calls: string[] = [];
  const client: RestoreClient = {
    async query(text: string) {
      calls.push(`query:${text}`);
      if (opts.failOn && text.includes(opts.failOn)) throw new Error('boom');
      if (text.includes('information_schema')) return { command: 'SELECT', rows: [{ n: opts.existingTables ?? 0 }] };
      if (text === 'COMMIT') return { command: opts.commitCommand ?? 'COMMIT' };
      return { command: 'OK' };
    },
    async copyIn(statement: string, data: string) {
      calls.push(`copy:${statement}:${JSON.stringify(data)}`);
      if (opts.failOn && statement.includes(opts.failOn)) throw new Error('boom');
    },
  };
  return { client, calls };
}

const SAMPLE = [
  '-- PostgreSQL database dump',
  'SET client_encoding = \'UTF8\';',
  'CREATE TABLE public.people (id integer, name text);',
  'COPY public.people (id, name) FROM stdin;',
  '1\tAlice',
  '2\tBob',
  '\\.',
  'CREATE TABLE public.notes (body text);',
  '-- PostgreSQL database dump complete',
  '--',
  '',
].join('\n');

test('SQL and COPY blocks are split apart and the COPY rows are kept as data', () => {
  const items = parsePlainDump(SAMPLE);
  assert.equal(items.length, 3);
  assert.deepEqual(items[0].kind, 'sql');
  assert.deepEqual(items[1], {
    kind: 'copy',
    statement: 'COPY public.people (id, name) FROM stdin',
    data: '1\tAlice\n2\tBob\n',
  });
  assert.equal(items[2].kind, 'sql');
  assert.match((items[2] as { text: string }).text, /CREATE TABLE public\.notes/);
});

test('a row inside a COPY block is data even when it begins with a backslash', () => {
  const dump = [
    'COPY public.logs (line) FROM stdin;',
    '\\!echo not-a-command',
    '\\N',
    '\\.',
    '',
  ].join('\n');
  const items = parsePlainDump(dump);
  assert.deepEqual(items, [{
    kind: 'copy',
    statement: 'COPY public.logs (line) FROM stdin',
    data: '\\!echo not-a-command\n\\N\n',
  }]);
});

test('a backslash line outside quoted text is refused before anything runs', () => {
  const dump = '-- dump\nSELECT 1;\n\\!echo hello\n';
  assert.throws(() => parsePlainDump(dump), /client command line/);
});

test('backslash text inside string literals, dollar-quoted bodies and comments is ordinary text', () => {
  const dump = [
    "INSERT INTO public.t VALUES ('a',",
    "'\\!not a line command');",
    "CREATE FUNCTION public.f() RETURNS text AS $body$",
    '\\!inside a function body',
    '$body$ LANGUAGE sql;',
    "INSERT INTO public.e VALUES (E'it\\'s\n\\!still text');",
    '/* block',
    '\\!inside a comment */',
    '-- \\!inside a line comment',
    'SELECT 2;',
    '',
  ].join('\n');
  const items = parsePlainDump(dump);
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, 'sql');
});

test('the markers that pg_dump writes for itself are skipped, not sent', () => {
  const dump = '\\restrict abc123\nSELECT 1;\n\\unrestrict abc123\n';
  const items = parsePlainDump(dump);
  assert.equal(items.length, 1);
  assert.equal(items[0].kind, 'sql');
  assert.equal((items[0] as { text: string }).text.trim(), 'SELECT 1;');
});

test('a COPY block with no terminator is refused', () => {
  const dump = 'COPY public.people (id) FROM stdin;\n1\n2\n';
  assert.throws(() => parsePlainDump(dump), /not closed/);
});

test('a dump that ends inside quoted text is refused', () => {
  assert.throws(() => parsePlainDump("SELECT 'unfinished;\n"), /ends inside a quoted/);
});

test('statements run inside one transaction and are committed', async () => {
  const { client, calls } = fakeClient();
  await restorePlainDump(CLEAN_SAMPLE, client);
  assert.equal(calls[0], 'query:BEGIN');
  assert.equal(calls[calls.length - 1], 'query:COMMIT');
  assert.ok(calls.some((c) => c.startsWith('copy:COPY public.people')));
  assert.ok(!calls.some((c) => c.startsWith('query:ROLLBACK')));
});

test('a failed statement rolls the whole restore back and reports the error', async () => {
  const { client, calls } = fakeClient({ failOn: 'notes' });
  await assert.rejects(restorePlainDump(SAMPLE, client), /boom/);
  assert.equal(calls[calls.length - 1], 'query:ROLLBACK');
  assert.ok(!calls.includes('query:COMMIT'));
});

test('a commit answered with a rollback is reported as a failed restore', async () => {
  const { client } = fakeClient({ commitCommand: 'ROLLBACK' });
  await assert.rejects(restorePlainDump(SAMPLE, client), /rolled back/);
});

test('a malformed dump is refused before a transaction is opened', async () => {
  const { client, calls } = fakeClient();
  await assert.rejects(restorePlainDump('SELECT 1;\n\\!id\n', client), /client command/);
  assert.deepEqual(calls, []);
});

// A dump as written by pg_dump with --clean --if-exists (DROP lines first).
const CLEAN_SAMPLE = [
  '-- PostgreSQL database dump',
  'DROP TABLE IF EXISTS public.people;',
  'CREATE TABLE public.people (id integer, name text);',
  'COPY public.people (id, name) FROM stdin;',
  '1\tAlice',
  '\\.',
  '-- PostgreSQL database dump complete',
  '--',
  '',
].join('\n');

test('backups are written with the clear-first flags', () => {
  assert.ok(PG_DUMP_FLAGS.includes('--clean'));
  assert.ok(PG_DUMP_FLAGS.includes('--if-exists'));
});

test('a dump with clear-first lines restores into a used database', async () => {
  const { client, calls } = fakeClient({ existingTables: 5 });
  await restorePlainDump(CLEAN_SAMPLE, client);
  assert.ok(!calls.some((c) => c.includes('information_schema')));
  assert.equal(calls[calls.length - 1], 'query:COMMIT');
});

test('a dump without clear-first lines is refused on a used database, before any change', async () => {
  const { client, calls } = fakeClient({ existingTables: 5 });
  await assert.rejects(restorePlainDump(SAMPLE, client), /empty database.*Nothing was changed/);
  assert.ok(!calls.includes('query:BEGIN'));
});

test('a dump without clear-first lines restores into an empty database', async () => {
  const { client, calls } = fakeClient({ existingTables: 0 });
  await restorePlainDump(SAMPLE, client);
  assert.equal(calls[calls.length - 1], 'query:COMMIT');
});

test('a rolled-back restore says that nothing was changed and gives the database error', async () => {
  const { client } = fakeClient({ failOn: 'notes' });
  await assert.rejects(restorePlainDump(CLEAN_SAMPLE.replace('COPY public.people', 'CREATE TABLE public.notes (x int);\nCOPY public.people'), client), /nothing was changed.*boom/);
});

test('a dump cut between statements is refused before anything runs (#98)', async () => {
  // Everything before the first COPY: the drop statements and no data. The trailer is missing.
  const cut = CLEAN_SAMPLE.split('COPY public.people')[0];
  const { client, calls } = fakeClient();
  await assert.rejects(restorePlainDump(cut, client), /incomplete.*Nothing was changed/);
  assert.deepEqual(calls, []);
});

test('a dump cut inside a COPY block is still refused', () => {
  const cut = CLEAN_SAMPLE.split('\\.')[0];
  assert.throws(() => requireCompleteDump(cut), /incomplete/);
});

// Real output of pg_dump 16 (plain format, a small test table with two rows).
const REAL_DUMP = readFileSync(join(__dirname, 'fixtures', 'pg16-plain-dump.sql'), 'utf8');
// Newer pg_dump releases (16.16 checked) also write a \restrict line at the top and an
// \unrestrict line after the end marker. Same dump, with those two lines added.
const REAL_DUMP_NEWER = '\\restrict abc123\n' + REAL_DUMP + '\\unrestrict abc123\n';

test('a dump written by the real pg_dump restores', async () => {
  const { client, calls } = fakeClient({ existingTables: 0 });
  await restorePlainDump(REAL_DUMP, client);
  assert.equal(calls[calls.length - 1], 'query:COMMIT');
});

test('a dump from a newer pg_dump with the \\unrestrict line restores', async () => {
  const { client, calls } = fakeClient({ existingTables: 0 });
  await restorePlainDump(REAL_DUMP_NEWER, client);
  assert.equal(calls[calls.length - 1], 'query:COMMIT');
});

test('a real dump cut just before the end marker is refused before anything runs (#98)', async () => {
  const cut = REAL_DUMP.slice(0, REAL_DUMP.indexOf('-- PostgreSQL database dump complete'));
  const { client, calls } = fakeClient({ existingTables: 0 });
  await assert.rejects(restorePlainDump(cut, client), /incomplete/);
  assert.deepEqual(calls, []);
});

test('a newer dump cut before the end marker is refused', () => {
  const cut = REAL_DUMP_NEWER.slice(0, REAL_DUMP_NEWER.indexOf('-- PostgreSQL database dump complete'));
  assert.throws(() => requireCompleteDump(cut), /incomplete/);
});

test('data after the end marker is refused', () => {
  assert.throws(() => requireCompleteDump(REAL_DUMP + '3\tCara\n'), /incomplete/);
});
