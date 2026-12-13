import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCookies, trustedRequestOrigin } from '../src/http/cookies.js';

test('parses encoded cookie values', () => {
  assert.equal(parseCookies('session=abc%2Fdef; theme=dark').session, 'abc/def');
});

test('malformed percent encoding does not throw or become an authenticated token', () => {
  assert.equal(parseCookies('session=%E0%A4%A').session, '%E0%A4%A');
});

test('first duplicate cookie wins to avoid ambiguous identity selection', () => {
  assert.equal(parseCookies('iom_buyer_session=buyer; iom_buyer_session=attacker').iom_buyer_session, 'buyer');
});

test('ignores malformed cookie fragments and preserves values containing equals', () => {
  const cookies = parseCookies('broken; token=a=b=c; =empty');
  assert.equal(cookies.token, 'a=b=c');
  assert.equal(Object.hasOwn(cookies, 'broken'), false);
});

test('requires an exact HTTPS origin match against the configured public URL origin', () => {
  assert.equal(trustedRequestOrigin('https://market.example', 'https://market.example/app'), true);
  assert.equal(trustedRequestOrigin('https://evil.example', 'https://market.example'), false);
  assert.equal(trustedRequestOrigin('null', 'https://market.example'), false);
  assert.equal(trustedRequestOrigin('', 'https://market.example'), false);
  assert.equal(trustedRequestOrigin('http://market.example', 'http://market.example'), false);
  assert.equal(trustedRequestOrigin('http://localhost:3000', 'http://localhost:3000'), true);
});
