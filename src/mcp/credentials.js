import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

function encryptionKey(value = process.env.MCP_CREDENTIALS_ENCRYPTION_KEY) {
  if (typeof value !== 'string' || !value) throw new Error('MCP_CREDENTIALS_ENCRYPTION_KEY is not configured');
  let key;
  try { key = Buffer.from(value, 'base64'); } catch { key = Buffer.alloc(0); }
  if (key.length !== 32 || key.toString('base64') !== value) {
    throw new Error('MCP_CREDENTIALS_ENCRYPTION_KEY must be a canonical base64-encoded 32-byte key');
  }
  return key;
}

function decodeCanonicalBase64(value, field, { minBytes = 1, maxBytes = 32768 } = {}) {
  if (typeof value !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error(`Invalid MCP credential ${field} encoding`);
  }
  const decoded = Buffer.from(value, 'base64');
  if (decoded.length < minBytes || decoded.length > maxBytes || decoded.toString('base64') !== value) {
    throw new Error(`Invalid MCP credential ${field} length or encoding`);
  }
  return decoded;
}

export function encryptMcpCredential(plaintext, keyValue) {
  if (typeof plaintext !== 'string' || plaintext.length < 1 || plaintext.length > 8192) {
    throw new Error('MCP credential must contain 1–8192 characters');
  }
  const key = encryptionKey(keyValue);
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return { ciphertext: ciphertext.toString('base64'), nonce: nonce.toString('base64'), tag: cipher.getAuthTag().toString('base64'), version: 1 };
}

export function decryptMcpCredential(record, keyValue) {
  if (!record || record.version !== 1 || typeof record.ciphertext !== 'string' || typeof record.nonce !== 'string' || typeof record.tag !== 'string') {
    throw new Error('Unsupported or invalid MCP credential record');
  }
  const key = encryptionKey(keyValue);
  const nonce = decodeCanonicalBase64(record.nonce, 'nonce', { minBytes: 12, maxBytes: 12 });
  const tag = decodeCanonicalBase64(record.tag, 'authentication tag', { minBytes: 16, maxBytes: 16 });
  const ciphertext = decodeCanonicalBase64(record.ciphertext, 'ciphertext', { minBytes: 1, maxBytes: 32768 });
  const decipher = createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}
