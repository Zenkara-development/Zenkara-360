import { prisma } from './prisma';
import { AppError } from '../middleware/errorHandler';

/**
 * Is an organization switched off by the platform admin?
 *
 * Checked on every authenticated request (middleware/authenticate.ts), so it
 * is cached for a short time. Suspending or reactivating calls
 * invalidateOrgStatus() so the change applies at once on this server; other
 * instances pick it up within TTL_MS.
 */

const TTL_MS = 30_000;
const cache = new Map<string, { suspended: boolean; reason: string | null; at: number }>();

export const ORG_SUSPENDED_CODE = 'ORG_SUSPENDED';

export async function orgSuspension(orgId: string): Promise<{ suspended: boolean; reason: string | null }> {
  const hit = cache.get(orgId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit;
  try {
    const org = await prisma.organization.findUnique({ where: { id: orgId }, select: { status: true, suspendedReason: true } });
    const entry = { suspended: org?.status === 'SUSPENDED', reason: org?.suspendedReason ?? null, at: Date.now() };
    cache.set(orgId, entry);
    return entry;
  } catch (err: any) {
    // Column not there yet (migration pending) → nothing can be suspended.
    if (err?.code === 'P2022' || err?.code === 'P2021') return { suspended: false, reason: null };
    throw err;
  }
}

export function invalidateOrgStatus(orgId: string): void {
  cache.delete(orgId);
}

export function suspendedError(reason: string | null): AppError {
  const e = new AppError(403, `Your organization's access has been suspended${reason ? `: ${reason}` : ''}. Contact the platform administrator.`);
  (e as any).code = ORG_SUSPENDED_CODE;
  return e;
}

/** Throws the "suspended" error when the org is switched off. No-op for platform admins (no org). */
export async function assertOrgActive(orgId: string | null | undefined): Promise<void> {
  if (!orgId) return;
  const s = await orgSuspension(orgId);
  if (s.suspended) throw suspendedError(s.reason);
}
