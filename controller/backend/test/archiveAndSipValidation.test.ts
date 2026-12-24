// Settings refuse a SIP URI that cannot be called (#105) and a local archive
// path outside the archive folder (#104), both on save, not only at run time.
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { isCallableSipUri } from '../src/services/sipUri';
import { resolveLocalArchivePath } from '../src/services/archiveTransfer';

test('refuses SIP URIs that cannot be called', () => {
  for (const uri of ['sip:@', 'sip:[2001', 'sip:192.0.2.5:99999', 'sip:192.0.2.5:0', 'sip:', 'sip:srs@', 'sip:999.1.1.1', 'http://x.example']) {
    assert.equal(isCallableSipUri(uri), false, uri);
  }
});

test('accepts SIP URIs with a usable host', () => {
  for (const uri of ['sip:srs@192.0.2.5:5060;transport=tcp', 'sips:srs.example', 'sip:[2001:db8::1]', 'sip:srs@10.0.0.5:5060', 'sip:srs@srs_host:5060', 'sip:srs_host']) {
    assert.equal(isCallableSipUri(uri), true, uri);
  }
});

test('refuses local archive paths outside the archive folder or in .ssh', () => {
  assert.throws(() => resolveLocalArchivePath('../old-transcripts'), /must stay within/);
  assert.throws(() => resolveLocalArchivePath('.ssh'), /can't be the .ssh folder/);
  assert.throws(() => resolveLocalArchivePath('.ssh/keys'), /can't be the .ssh folder/);
});

test('accepts a normal subfolder of the archive folder', () => {
  assert.ok(resolveLocalArchivePath('transcripts/2026').endsWith('transcripts/2026'));
});
