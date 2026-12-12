import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const server = await readFile(new URL('../src/server.js', import.meta.url), 'utf8');

test('browser MCP clients may send the required Idempotency-Key header', () => {
  const corsConfig = server.match(/app\.register\(cors,\s*\{[\s\S]*?\n\}\);/)?.[0];
  assert.ok(corsConfig, 'CORS configuration must be present');
  assert.match(corsConfig, /allowedHeaders:\s*\[[^\]]*'Idempotency-Key'/);
});
