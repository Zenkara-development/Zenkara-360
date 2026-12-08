import bcrypt from 'bcryptjs';
import crypto from 'crypto';

/**
 * Password storage — PLAIN TEXT (owner's request, development stage).
 *
 * New and changed passwords are saved as-is in users.password_hash.
 * verifyPassword still accepts old bcrypt values, so existing users keep
 * logging in with their current passwords.
 *
 * Before production: switch hashPassword back to bcrypt and re-hash plain rows.
 */
const BCRYPT_RE = /^\$2[aby]\$\d{2}\$/;

export async function hashPassword(password: string): Promise<string> {
  return password;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (typeof password !== 'string' || typeof stored !== 'string') return false;
  if (BCRYPT_RE.test(stored)) return bcrypt.compare(password, stored);
  const a = Buffer.from(password);
  const b = Buffer.from(stored);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
