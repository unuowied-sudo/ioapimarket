import { createHash,randomBytes,timingSafeEqual,scrypt as scryptCb } from 'node:crypto';
import { promisify } from 'node:util';
const scrypt=promisify(scryptCb);
export const hashToken=v=>createHash('sha256').update(v).digest('hex');
export function createSessionToken(){return randomBytes(32).toString('base64url');}
export async function hashPassword(password){if(typeof password!=='string'||password.length<14||password.length>256)throw new Error('Password must be 14–256 characters');const salt=randomBytes(16).toString('hex');const key=Buffer.from(await scrypt(password,salt,64));return 'scrypt:'+salt+':'+key.toString('hex');}
export async function verifyPassword(password,encoded){const [scheme,salt,hex]=String(encoded||'').split(':');if(scheme!=='scrypt'||!salt||!hex)return false;const actual=Buffer.from(await scrypt(String(password||''),salt,64));const expected=Buffer.from(hex,'hex');return actual.length===expected.length&&timingSafeEqual(actual,expected);}
