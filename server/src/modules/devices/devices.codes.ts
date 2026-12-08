/** Credential helpers for attendance terminals (no database access, so unit-testable). */
import crypto from 'crypto';

export const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

/** 32 random bytes, URL-safe. */
export function newDeviceSecret(): string {
  return crypto.randomBytes(32).toString('base64url');
}

/** Human-typable one-time code, e.g. "K7QM-4XPA" (no 0/O/1/I). ~40 bits. */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function newActivationCode(): string {
  const bytes = crypto.randomBytes(8);
  const chars = Array.from(bytes, b => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
  return `${chars.slice(0, 4)}-${chars.slice(4)}`;
}
export function normalizeActivationCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, '');
}
export const ACTIVATION_TTL_MS = 24 * 60 * 60 * 1000;
