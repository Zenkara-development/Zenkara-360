/**
 * Every JWT this server issues is signed with JWT_SECRET, but they are NOT
 * interchangeable: staff access tokens, customer-portal sessions and the
 * short-lived OAuth "state" values (Entra / calendar / storage) all share the
 * secret. Before this helper, authenticate() only checked the signature, so a
 * portal session or an Entra state value (which anonymous visitors can obtain
 * from GET /api/auth/entra/:slug/login) was accepted as a staff session — with
 * req.user.id / orgId undefined, which Prisma treats as "no filter".
 *
 * Fix: every token carries a `typ` claim, and each verifier only accepts its
 * own type plus the claims it needs. Access tokens expire in minutes and are
 * re-issued by /auth/refresh, so requiring `typ` logs nobody out for longer
 * than one silent refresh.
 */
import jwt from 'jsonwebtoken';

const ALG: jwt.Algorithm = 'HS256';

export type AccessClaims = { id: string; role: string; email: string; orgId: string };

export function signAccessToken(user: AccessClaims): string {
  return jwt.sign({ ...user, typ: 'access' }, process.env.JWT_SECRET!, {
    algorithm: ALG,
    expiresIn: (process.env.JWT_EXPIRES_IN || '15m') as jwt.SignOptions['expiresIn'],
  });
}

/** Throws on anything that is not a well-formed staff access token. */
export function verifyAccessToken(token: string): AccessClaims {
  const p = jwt.verify(token, process.env.JWT_SECRET!, { algorithms: [ALG] }) as any;
  if (!p || p.typ !== 'access') throw new Error('not an access token');
  if (typeof p.id !== 'string' || !p.id) throw new Error('missing id');
  if (typeof p.role !== 'string' || !p.role) throw new Error('missing role');
  if (typeof p.email !== 'string') throw new Error('missing email');
  // Org-less PLATFORM_ADMIN logins carry orgId '' (see auth.controller login);
  // every other role must belong to an org.
  if (typeof p.orgId !== 'string' || (!p.orgId && p.role !== 'PLATFORM_ADMIN')) throw new Error('missing orgId');
  return { id: p.id, role: p.role, email: p.email, orgId: p.orgId };
}

export type StateKind = 'entra_state' | 'calendar_state' | 'storage_state';

export function signState<T extends object>(kind: StateKind, payload: T, expiresIn: jwt.SignOptions['expiresIn'] = '10m'): string {
  return jwt.sign({ ...payload, typ: kind }, process.env.JWT_SECRET!, { algorithm: ALG, expiresIn });
}

export function verifyState<T>(kind: StateKind, token: string): T {
  const p = jwt.verify(token, process.env.JWT_SECRET!, { algorithms: [ALG] }) as any;
  if (!p || p.typ !== kind) throw new Error('wrong state type');
  return p as T;
}
