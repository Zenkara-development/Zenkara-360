import { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { AppError } from '../middleware/errorHandler';
import { AuthRequest } from '../middleware/authenticate';
import { assertCanManageUser } from './roleRank';

/**
 * The designation ladder: which job titles exist in an org and how senior each
 * is (level 1 = most senior). Three rules hang off it:
 *
 *  1. An employee's designation must be on the ladder.
 *  2. An employee reports to someone strictly more senior.
 *  3. You may only give out designations below your own — so the Admin sets
 *     CEO / CTO / HR Manager, and HR then sets everyone under that. Likewise
 *     you can't change the designation or manager of someone at or above you.
 *
 * Employee.designation stays a free-text column (payroll rules and payslips
 * match on it), so this module validates the string against the ladder rather
 * than storing a foreign key.
 */

export const DEFAULT_LADDER: Array<{ name: string; level: number; description: string }> = [
  { name: 'CEO', level: 1, description: 'Chief Executive Officer' },
  { name: 'CTO', level: 2, description: 'Chief Technology Officer' },
  { name: 'HR Manager', level: 3, description: 'Runs HR; adds and manages everyone below' },
  { name: 'Senior Manager', level: 4, description: '' },
  { name: 'Manager', level: 5, description: '' },
  { name: 'Team Lead', level: 6, description: '' },
  { name: 'Team Member', level: 7, description: '' },
];

export type LadderRow = { id: string; name: string; level: number; description: string | null };

/** True when the designations table doesn't exist yet (migration not applied on this database). */
export function isMissingTable(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && (e.code === 'P2021' || e.code === 'P2022');
}

/**
 * The org's ladder, most senior first. Seeds the default ladder the first time
 * an org asks. Returns null when the table isn't there yet, so every rule
 * below becomes a no-op instead of breaking employee saves on a database that
 * hasn't been migrated.
 */
export async function getLadder(orgId: string): Promise<LadderRow[] | null> {
  try {
    const select = { id: true, name: true, level: true, description: true };
    let rows = await prisma.designation.findMany({ where: { orgId }, select, orderBy: [{ level: 'asc' }, { name: 'asc' }] });
    if (!rows.length) {
      await prisma.designation.createMany({
        data: DEFAULT_LADDER.map(d => ({ orgId, name: d.name, level: d.level, description: d.description || null })),
        skipDuplicates: true,
      });
      rows = await prisma.designation.findMany({ where: { orgId }, select, orderBy: [{ level: 'asc' }, { name: 'asc' }] });
    }
    return rows;
  } catch (e) {
    if (isMissingTable(e)) return null;
    throw e;
  }
}

const norm = (s: string) => s.trim().toLowerCase();

export function levelOf(ladder: LadderRow[], designation: string | null | undefined): number | undefined {
  if (!designation) return undefined;
  return ladder.find(d => norm(d.name) === norm(designation))?.level;
}

/** The caller's own seniority: 0 for a Super Admin, else their employee designation's level (Infinity if none). */
export async function callerLevel(req: AuthRequest, ladder: LadderRow[]): Promise<{ level: number; title: string | null }> {
  if (req.user!.role === 'SUPER_ADMIN') return { level: 0, title: null };
  const me = await prisma.employee.findFirst({
    where: { orgId: req.user!.orgId, userId: req.user!.id },
    select: { designation: true },
  });
  const lvl = levelOf(ladder, me?.designation);
  return { level: lvl ?? Infinity, title: me?.designation ?? null };
}

function belowYouMessage(caller: { level: number; title: string | null }): string {
  return caller.level === Infinity
    ? "Your own designation isn't on the ladder yet — ask your admin to set it before you assign designations."
    : `You can only give designations below your own (${caller.title}).`;
}

/** Ladder-editing guard: non-admins may only add/edit/remove rungs strictly below their own. */
export async function assertCanEditRung(req: AuthRequest, ladder: LadderRow[], level: number): Promise<void> {
  const caller = await callerLevel(req, ladder);
  if (level <= caller.level) {
    throw new AppError(403, caller.level === Infinity
      ? belowYouMessage(caller)
      : `You can only change ladder levels below your own (${caller.title}, level ${caller.level}).`);
  }
}

/**
 * Validates a create/update of an employee's designation and/or manager.
 * Pass `existing` for updates. Fields left undefined are "not changing".
 */
export async function assertDesignationChange(
  req: AuthRequest,
  change: { designation?: string | null; managerId?: string | null },
  existing?: { id: string; designation: string | null; managerId: string | null; userId?: string | null } | null,
): Promise<void> {
  const designationChanging = change.designation !== undefined && (change.designation ?? null) !== (existing?.designation ?? null);
  const managerChanging = change.managerId !== undefined && (change.managerId ?? null) !== (existing?.managerId ?? null);
  if (!designationChanging && !managerChanging) return;

  const orgId = req.user!.orgId;
  const ladder = await getLadder(orgId);
  if (!ladder) return; // ladder not migrated on this database yet

  // Rule 1 — must be a real rung.
  const newDesignation = change.designation !== undefined ? change.designation : existing?.designation ?? null;
  const newLevel = levelOf(ladder, newDesignation);
  if (designationChanging && change.designation && newLevel === undefined) {
    throw new AppError(400, `"${change.designation}" is not on your designation ladder. Add it under Org Structure → Designations first.`);
  }

  // Rule 3 — only below your own level, and never on someone at or above you.
  const caller = await callerLevel(req, ladder);
  if (existing?.userId && existing.userId !== req.user!.id) {
    // Also covers people with no designation yet — e.g. HR must not be able
    // to give the Admin a "Team Member" title.
    await assertCanManageUser(req.user!.id, existing.userId);
  }
  if (existing) {
    const currentLevel = levelOf(ladder, existing.designation);
    if (currentLevel !== undefined && currentLevel <= caller.level) {
      throw new AppError(403, `You can't change the designation or manager of someone at or above your own level (${existing.designation}).`);
    }
  }
  if (designationChanging && newLevel !== undefined && newLevel <= caller.level) {
    throw new AppError(403, belowYouMessage(caller));
  }

  // Rule 2 — report to someone more senior.
  const managerId = change.managerId !== undefined ? change.managerId : existing?.managerId ?? null;
  if (managerId && newLevel !== undefined) {
    const mgr = await prisma.employee.findFirst({ where: { id: managerId, orgId }, select: { displayName: true, designation: true } });
    if (!mgr) throw new AppError(400, 'Reporting manager not found in your organization');
    const mgrLevel = levelOf(ladder, mgr.designation);
    if (mgrLevel !== undefined && mgrLevel >= newLevel) {
      throw new AppError(400, `A ${newDesignation} must report to someone more senior — ${mgr.displayName} is ${mgr.designation}.`);
    }
  }

  // …and nobody already reporting to them may end up at or above them.
  if (existing && designationChanging && newLevel !== undefined) {
    const reports = await prisma.employee.findMany({ where: { orgId, managerId: existing.id }, select: { displayName: true, designation: true } });
    const clash = reports.find(r => { const l = levelOf(ladder, r.designation); return l !== undefined && l <= newLevel; });
    if (clash) {
      throw new AppError(400, `${clash.displayName} (${clash.designation}) reports to this person, so they must stay more senior than ${clash.designation}.`);
    }
  }
}
