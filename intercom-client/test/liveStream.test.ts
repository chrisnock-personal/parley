// Issue #8: named SSE events must reach the control handler, not the live
// state callback. No network: fetch is stubbed with a small byte stream.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readStream } from '../src/liveStream.ts';

function sse(body: string): Response {
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(body));
      controller.close();
    },
  }), { status: 200 });
}

test('data frames go to onData, event: control frames go to onEvent', async () => {
  const original = globalThis.fetch;
  const data: unknown[] = [];
  const events: { event: string; data: unknown }[] = [];
  globalThis.fetch = (async () => sse(
    'data: {"online":["1001"]}\n\n' +
    'event: control\ndata: {"id":"c1","kind":"group_join","code":"floor-a"}\n\n' +
    ': hb\n\n',
  )) as typeof fetch;
  try {
    await readStream('/stream', 'token', (x) => data.push(x), new AbortController().signal,
      (event, payload) => events.push({ event, data: payload }));
  } finally { globalThis.fetch = original; }
  assert.deepEqual(data, [{ online: ['1001'] }]);
  assert.deepEqual(events, [{ event: 'control', data: { id: 'c1', kind: 'group_join', code: 'floor-a' } }]);
});
