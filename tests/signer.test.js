import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSig, encodeQueryParams, percentEncode } from '../src/signer.js';
import { buildShareUrl } from '../src/api.js';
import { formatDateTime, parseExpiry } from '../src/config.js';

test('percentEncode matches Python urllib.parse.quote(s, safe="")', () => {
  const input = 'lynkco://wx/?routeUrl=/pages/exploration/article/index.js?id=2072260486405246976';
  const expected =
    'lynkco%3A%2F%2Fwx%2F%3FrouteUrl%3D%2Fpages%2Fexploration%2Farticle%2Findex.js%3Fid%3D2072260486405246976';
  assert.equal(percentEncode(input), expected);
  assert.equal(percentEncode("a!b'c(d)e*f"), 'a%21b%27c%28d%29e%2Af');
});

test('encodeQueryParams sorts keys and encodes spaces as +', () => {
  const q = encodeQueryParams({ z: 'hello world', a: '1/2', m: 'foo~bar' });
  assert.equal(q, 'a=1%2F2&m=foo~bar&z=hello+world');
});

test('buildSig produces deterministic HmacSHA256 headers', () => {
  const sig = buildSig(
    'POST',
    '/up/api/v1/user/sign',
    { b: '2', a: '1' },
    { timestamp: '1700000000000', nonce: '11111111-2222-3333-4444-555555555555' }
  );

  assert.equal(sig['X-Ca-Key'], '204644386');
  assert.equal(sig['X-Ca-Nonce'], '11111111-2222-3333-4444-555555555555');
  assert.equal(sig['X-Ca-Timestamp'], '1700000000000');
  assert.equal(sig['X-Ca-Signature-Method'], 'HmacSHA256');
  assert.equal(
    sig['X-Ca-Signature-Headers'],
    'X-Ca-Key,X-Ca-Timestamp,X-Ca-Nonce,X-Ca-Signature-Method'
  );
  assert.equal(sig.Accept, '*/*');
  assert.match(sig['X-Ca-Signature'], /^[A-Za-z0-9+/=]{44}$/);
});

test('buildShareUrl constructs expected H5 URL', () => {
  const url = buildShareUrl('2072260486405246976', 'ABCDEF0123456789ABCDEF0123456789');
  assert.equal(
    url,
    'https://h5.lynkco.com/app-h5/dist/web/pages/exploration/article/index.html?id=2072260486405246976&isShare=lynkco%3A%2F%2Fwx%2F%3FrouteUrl%3D%2Fpages%2Fexploration%2Farticle%2Findex.js%3Fid%3D2072260486405246976&shareCode=ABCDEF0123456789ABCDEF0123456789'
  );
});

test('parseExpiry handles ms, seconds, ISO UTC, and naive Beijing time', () => {
  assert.equal(parseExpiry(1700000000000).getTime(), 1700000000000);
  assert.equal(parseExpiry(1700000000).getTime(), 1700000000000);
  assert.equal(parseExpiry('2026-12-14T01:00:00Z').getTime(), Date.parse('2026-12-14T01:00:00Z'));
  assert.equal(
    formatDateTime(parseExpiry('2026-12-14 09:00:00')),
    '2026-12-14 09:00:00'
  );
  assert.equal(parseExpiry(''), null);
  assert.equal(parseExpiry(null), null);
});
