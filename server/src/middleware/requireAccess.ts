import { Response, NextFunction } from 'express';
import { AuthRequest, requireRole } from './authenticate';
import { AppError } from './errorHandler';
import { getPermCtx, scopeFor, isKnownPermission } from '../utils/permissions';

/**
 * Bridges the two access systems.
 *
 * Route guards were written against the six-value UserRole enum
 * (requireRole(...MANAGERS)). Roles added later through the Role table —
 * HR Manager, Finance, Executive, or anything an admin creates — have no
 * enum value, so their holders are stored as EMPLOYEE and every manager-gated
 * route turned them away even when their Role grants the permission.
 *
 * requireRoleOr() keeps the old behaviour for the listed roles unchanged and
 * additionally lets in anyone whose Role grants `permissionKey` org-wide
 * (scope ALL). Org-wide, because every route it guards acts on other
 * people's records across the organization.
 */
export function requireRoleOr(roles: readonly string[], permissionKey: string) {
  // scopeFor() treats unknown keys as "allowed" (default-open for unmigrated
  // controllers) — a typo here must fail at boot, not open the route.
  if (!isKnownPermission(permissionKey)) {
    throw new Error(`requireRoleOr: unknown permission key "${permissionKey}"`);
  }
  // IT and Sales managers are not HR: for HR permissions only the Super Admin
  // passes by role; everyone else needs the permission granted org-wide.
  const roleGate = requireRole(...(isHrKey(permissionKey) ? roles.filter(r => !NOT_HR_ROLES.has(r)) : roles));

  return (req: AuthRequest, res: Response, next: NextFunction) => {
    let roleOk = false;
    try {
      roleGate(req, res, () => { roleOk = true; });
    } catch (err) {
      // API keys and platform admins keep exactly the old answer.
      if (!req.user || req.user.role === 'API' || req.user.role === 'PLATFORM_ADMIN') return next(err);
    }
    if (roleOk) return next();

    hasOrgWide(req, permissionKey)
      .then(ok => (ok ? next() : next(new AppError(403, 'Insufficient permissions'))))
      .catch(next);
  };
}

const MANAGER_ROLES = new Set(['SUPER_ADMIN', 'IT_MANAGER', 'CRM_MANAGER']);
/** Manager roles that run their own module (IT desk, Sales) but not HR. */
const NOT_HR_ROLES = new Set(['IT_MANAGER', 'CRM_MANAGER']);
function isHrKey(permissionKey: string): boolean {
  return permissionKey.startsWith('hr.');
}

/**
 * In-controller twin of requireRoleOr(MANAGERS, key): "may this caller act on
 * everyone's records for `permissionKey`?" Replaces the hard-coded
 * MANAGER_ROLES.includes(req.user.role) checks in the HR controllers.
 */
export async function isOrgWide(req: AuthRequest, permissionKey: string): Promise<boolean> {
  if (!req.user) return false;
  if (MANAGER_ROLES.has(req.user.role) && !(isHrKey(permissionKey) && NOT_HR_ROLES.has(req.user.role))) return true;
  return hasOrgWide(req, permissionKey);
}

/** Salaries and other people's payslips: the Super Admin, or a role holding the permission org-wide (HR). Unlike isOrgWide, IT and Sales managers don't qualify by role. */
export async function isPayrollAdmin(req: AuthRequest, permissionKey: string): Promise<boolean> {
  if (!req.user) return false;
  if (req.user.role === 'SUPER_ADMIN') return true;
  return hasOrgWide(req, permissionKey);
}

/**
 * HR's admin powers (adjust a balance, modify approved leave, convert an
 * absence, set a salary) are for other people's records. On your own record
 * they would let HR approve or pay themselves, so only the Super Admin may.
 */
export function assertNotOwnRecord(req: AuthRequest, targetUserId: string, what: string): void {
  if (req.user && req.user.role !== 'SUPER_ADMIN' && req.user.id === targetUserId) {
    throw new AppError(403, `You can't ${what} for yourself — ask another HR person or an admin`);
  }
}

async function hasOrgWide(req: AuthRequest, permissionKey: string): Promise<boolean> {
  if (!req.user || !req.user.orgId) return false;
  const ctx = await getPermCtx(req.user);
  return scopeFor(ctx, permissionKey) === 'ALL';
}
