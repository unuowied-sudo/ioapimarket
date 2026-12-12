import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server = await readFile(new URL('../src/server.js', import.meta.url), 'utf8');

test('browser MCP clients may send the required Idempotency-Key header', () => {
  assert.match(server, /allowedHeaders:\s*\[[^\]]*'Idempotency-Key'/);
  assert.match(server, /Idempotency-Key HTTP header/);
});
