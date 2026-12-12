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
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(record.nonce, 'base64'));
  decipher.setAuthTag(Buffer.from(record.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(record.ciphertext, 'base64')), decipher.final()]).toString('utf8');
}
