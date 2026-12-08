import { prisma } from './prisma';
import { AppError } from '../middleware/errorHandler';
import { SYSTEM_ROLES } from './permissions';

/**
 * Seniority rules for handing out roles.
 *
 * Role.rank: lower number = more senior (Super Admin 0, Executive 10,
 * HR / IT / Sales Manager 20, Finance 30, staff 50, Employee 90).
 * Nobody but a Super Admin may give a role more senior than their own, or
 * change the login of someone more senior than them — otherwise an HR Manager
 * (or IT Manager) could make themselves or a friend Super Admin.
 */

const USER_ROLE_ENUM = new Set(['SUPER_ADMIN', 'CRM_MANAGER', 'SALES_REP', 'IT_MANAGER', 'IT_AGENT', 'EMPLOYEE']);
const RANK_BY_KEY = new Map(SYSTEM_ROLES.map(r => [r.key, r.rank]));

/**
 * Role.legacyRole → the value stored in User.role (a Postgres enum).
 * Roles such as HR_MANAGER / FINANCE / EXECUTIVE have no enum value; writing
 * them raw made the insert fail. They are stored as EMPLOYEE and get their
 * real access from roleId (see middleware/requireAccess.ts).
 */
export function toUserRoleEnum(legacyRole: string | null | undefined): any {
  return legacyRole && USER_ROLE_ENUM.has(legacyRole) ? legacyRole : 'EMPLOYEE';
}

export async function rankOfUser(userId: string): Promise<number> {
  const u = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true, roleRef: { select: { rank: true } } },
  });
  if (!u) return 100;
  if (u.role === 'SUPER_ADMIN') return 0;
  return u.roleRef?.rank ?? RANK_BY_KEY.get(u.role) ?? 100;
}

/** Throws 403 if the caller may not hand out a role of `roleRank`. */
export async function assertCanGrantRank(callerId: string, roleRank: number): Promise<void> {
  const callerRank = await rankOfUser(callerId);
  if (callerRank === 0) return;
  if (roleRank < callerRank) {
    throw new AppError(403, 'You cannot give someone a role more senior than your own');
  }
}

/** Seniority of a role being handed out: its Role.rank, else the built-in rank of its legacy enum. */
export async function rankOfRole(roleId: string | null | undefined, legacyRole?: string | null): Promise<number> {
  if (roleId) {
    const r = await prisma.role.findUnique({ where: { id: roleId }, select: { rank: true } });
    if (r) return r.rank;
  }
  if (legacyRole === 'SUPER_ADMIN') return 0;
  return RANK_BY_KEY.get(legacyRole ?? '') ?? 90;
}

/**
 * Logins and roles (grant, revoke, change role, deactivate, reset password):
 * stricter than editing a profile. Nobody changes their own access, and
 * apart from a Super Admin you can only act on someone *junior* to you —
 * peers can't touch each other, so an IT Manager cannot revoke HR's login
 * or hand themselves or a friend the HR Manager role.
 */
export async function assertCanChangeAccess(callerId: string, targetUserId: string): Promise<void> {
  if (callerId === targetUserId) throw new AppError(403, 'You cannot change your own login or role');
  const callerRank = await rankOfUser(callerId);
  if (callerRank === 0) return;
  if ((await rankOfUser(targetUserId)) <= callerRank) {
    throw new AppError(403, 'Only an admin can change the login of someone at or above your level');
  }
}

/** Throws 403 unless the role being handed out is junior to the caller's own (Super Admin excepted). */
export async function assertCanGrantRole(callerId: string, roleRank: number): Promise<void> {
  const callerRank = await rankOfUser(callerId);
  if (callerRank === 0) return;
  if (roleRank <= callerRank) {
    throw new AppError(403, 'Only an admin can give someone a role at or above your own level');
  }
}

/** Throws 403 if the target's login is more senior than the caller's. */
export async function assertCanManageUser(callerId: string, targetUserId: string): Promise<void> {
  const callerRank = await rankOfUser(callerId);
  if (callerRank === 0) return;
  if ((await rankOfUser(targetUserId)) < callerRank) {
    throw new AppError(403, 'You cannot change the login of someone more senior than you');
  }
}
