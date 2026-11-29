// Reads a server-sent-events stream with fetch() (issue #12), so the
// Authorization header carries the token (EventSource can't send one).
// Calls onData with each unnamed `data:` JSON payload; named events (issue
// #8's `event: control`) go to onEvent instead, so a button command can't be
// mistaken for a live-update frame. Resolves when the stream ends and rejects
// on a network or HTTP error, so the caller can fall back to polling and
// reconnect.
export async function readStream<T>(
  url: string, token: string, onData: (data: T) => void, signal: AbortSignal,
  onEvent?: (event: string, data: unknown) => void,
): Promise<void> {
  const resp = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'text/event-stream' }, signal });
  if (!resp.ok || !resp.body) throw new Error(`stream HTTP ${resp.status}`);
  const reader = resp.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buf += value;
    let i: number;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const eventLines = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const event = eventLines.split('\n').find((l) => l.startsWith('event: '))?.slice(7);
      const data = eventLines.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n');
      if (!data) continue;
      if (event && onEvent) {
        try { onEvent(event, JSON.parse(data) as unknown); } catch { /* a bad frame can't break the stream */ }
      } else if (!event) {
        onData(JSON.parse(data) as T);
      }
    }
  }
}
