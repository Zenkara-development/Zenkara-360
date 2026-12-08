// Leave policy rules that sit on top of the leave types:
//   balances  — quota by year (history), pro rata for joiners, monthly accrual,
//               carry-forward, comp-off credits that lapse, leave split across years
//   rules     — notice, longest request, back-dated limits, probation
//   approval  — MANAGER | MANAGER_HR | TWO_LEVEL flows
import type { LeaveType } from '@prisma/client';
import { prisma } from './prisma';
import { AppError } from '../middleware/errorHandler';
import { countLeaveDays, todayIn, userTimezone } from './attendanceRegister';

const DAY = 86_400_000;
const half = (n: number) => Math.round(n * 2) / 2;
const tenth = (n: number) => Math.round(n * 10) / 10;

// ─── Quota by year ───────────────────────────────────────────────────────────

/** The quota that applied in `year`: the latest history row at or before it, else the type's current quota. */
export function quotaFor(type: Pick<LeaveType, 'id' | 'annualQuota'>, year: number, history: { leaveTypeId: string; fromYear: number; annualQuota: number }[]) {
  const rows = history.filter(h => h.leaveTypeId === type.id && h.fromYear <= year).sort((a, b) => b.fromYear - a.fromYear);
  return rows[0]?.annualQuota ?? type.annualQuota;
}

/**
 * Remember the old quota for past years before a type's quota changes, so
 * balances of earlier years stay what they were.
 */
export async function recordQuotaChange(orgId: string, type: LeaveType, newQuota: number, now = new Date()) {
  if (newQuota === type.annualQuota) return;
  const year = now.getUTCFullYear();
  const existing = await prisma.leaveQuotaHistory.count({ where: { leaveTypeId: type.id } });
  if (existing === 0) {
    await prisma.leaveQuotaHistory.create({ data: { orgId, leaveTypeId: type.id, fromYear: 1970, annualQuota: type.annualQuota } });
  }
  await prisma.leaveQuotaHistory.upsert({
    where: { leaveTypeId_fromYear: { leaveTypeId: type.id, fromYear: year } },
    create: { orgId, leaveTypeId: type.id, fromYear: year, annualQuota: newQuota },
    update: { annualQuota: newQuota },
  });
}

/**
 * Days of quota earned in `year` as of `asOf`:
 *   ANNUAL  — the whole quota (pro rata from the joining month in the joining year, if set)
 *   MONTHLY — quota/12 for each month started so far (from the joining month in the joining year)
 */
export function earnedQuota(type: LeaveType, quota: number, year: number, asOf: Date, joiningDate: Date | null) {
  let fromMonth = 0;
  if (joiningDate) {
    const jy = joiningDate.getUTCFullYear();
    if (jy > year) return 0;
    if (jy === year && (type.prorateFirstYear || type.accrual === 'MONTHLY')) fromMonth = joiningDate.getUTCMonth();
  }
  let toMonth = 12;
  if (type.accrual === 'MONTHLY') {
    const ay = asOf.getUTCFullYear();
    toMonth = year < ay ? 12 : year > ay ? 0 : asOf.getUTCMonth() + 1;
  }
  const months = Math.max(0, toMonth - fromMonth);
  return months >= 12 ? quota : half((quota * months) / 12);
}

// ─── Balances ────────────────────────────────────────────────────────────────

export interface BalanceRow {
  leaveType: LeaveType;
  /** Quota earned this year (after pro rata / monthly accrual) */
  quota: number;
  /** The full yearly quota for this year */
  fullQuota: number;
  carriedForward: number;
  /** Manual credits/debits, active comp-off credits and encashments */
  adjustments: number;
  compOff: number;
  encashed: number;
  used: number;
  remaining: number | null;
  entitlement: number;
}

/** Days of an approved request that fall in each calendar year (leave crossing New Year is split). */
async function splitByYear(orgId: string, r: { userId: string; startDate: Date; endDate: Date; days: any; halfDay: boolean }, type?: LeaveType) {
  const sy = r.startDate.getUTCFullYear(), ey = r.endDate.getUTCFullYear();
  if (sy === ey) return { [sy]: Number(r.days) } as Record<number, number>;
  const { byYear } = await countLeaveDays(orgId, r.userId, r.startDate, r.endDate, r.halfDay, { sandwich: !!type?.sandwichRule });
  return byYear;
}

/** How many years back carry-forward is followed. */
const MAX_CARRY_YEARS = 10;

export async function computeBalances(orgId: string, userId: string, year: number, asOf = new Date()): Promise<BalanceRow[]> {
  const yearEnd = new Date(Date.UTC(year + 1, 0, 1));
  // Carry-forward builds up over the years, so balances are worked out year by
  // year from when the person started (at most MAX_CARRY_YEARS back).
  const [types, approved, adjustments, history, emp, user] = await Promise.all([
    prisma.leaveType.findMany({ where: { orgId, isActive: true }, orderBy: { name: 'asc' } }),
    prisma.leaveRequest.findMany({ where: { orgId, userId, status: 'APPROVED', startDate: { lt: yearEnd }, endDate: { gte: new Date(Date.UTC(year - MAX_CARRY_YEARS, 0, 1)) } } }),
    prisma.leaveBalanceAdjustment.findMany({ where: { orgId, userId, year: { gte: year - MAX_CARRY_YEARS, lte: year } } }),
    prisma.leaveQuotaHistory.findMany({ where: { orgId } }),
    prisma.employee.findFirst({ where: { orgId, userId }, select: { joiningDate: true } }),
    prisma.user.findUnique({ where: { id: userId }, select: { createdAt: true } }),
  ]);
  const typeById = new Map(types.map(t => [t.id, t]));
  // used[typeId][year]
  const used = new Map<string, Record<number, number>>();
  for (const r of approved) {
    const split = await splitByYear(orgId, r, typeById.get(r.leaveTypeId));
    const m = used.get(r.leaveTypeId) ?? {};
    for (const [y, d] of Object.entries(split)) m[Number(y)] = (m[Number(y)] ?? 0) + d;
    used.set(r.leaveTypeId, m);
  }
  const usedIn = (typeId: string, y: number) => tenth(used.get(typeId)?.[y] ?? 0);
  const joining = emp?.joiningDate ?? null;

  /** Adjustments of a type in a year, as of a date: lapsed comp-off only counts where it was already used. */
  const adjFor = (t: LeaveType, y: number, at: Date) => {
    const list = adjustments.filter(a => a.leaveTypeId === t.id && a.year === y);
    let manual = 0, compActive = 0, compLapsed = 0, encashed = 0;
    for (const a of list) {
      const d = Number(a.days);
      if (a.kind === 'COMP_OFF') { if (a.expiresOn && a.expiresOn.getTime() < at.getTime()) compLapsed += d; else compActive += d; }
      else if (a.kind === 'ENCASHMENT') encashed += d;
      else manual += d;
    }
    return { manual, compActive, compLapsed, encashed };
  };

  // First year with a balance: the joining year, else the year the login was
  // created; never more than MAX_CARRY_YEARS back.
  const firstYear = Math.max(year - MAX_CARRY_YEARS, (joining ?? user?.createdAt ?? new Date(Date.UTC(year, 0, 1))).getUTCFullYear());
  const closingMemo = new Map<string, number>();

  /** Days carried into `y`, as of `at`. */
  const carriedInto = (t: LeaveType, y: number, at: Date): number => {
    if (!t.carryForward || y - 1 < firstYear) return 0;
    const prevRemaining = closingOf(t, y - 1);
    let carried = Math.min(prevRemaining, t.carryForwardMaxDays || prevRemaining);
    if (t.carryForwardExpiryMonths > 0 && at >= new Date(Date.UTC(y, t.carryForwardExpiryMonths, 1))) {
      // Expired: only the part already consumed that year counts (consumed first-in-first-out)
      carried = Math.min(carried, usedIn(t.id, y));
    }
    return carried;
  };
  /** Balance left at the end of year `y` (what's available to carry into y+1). */
  const closingOf = (t: LeaveType, y: number): number => {
    const key = `${t.id}:${y}`;
    const hit = closingMemo.get(key);
    if (hit !== undefined) return hit;
    const end = new Date(Date.UTC(y + 1, 0, 1) - 1);
    const used_ = usedIn(t.id, y);
    const a = adjFor(t, y, end);
    const ent = earnedQuota(t, quotaFor(t, y, history), y, end, joining) + carriedInto(t, y, end) + a.manual + a.compActive + Math.min(a.compLapsed, used_) + a.encashed;
    const out = Math.max(0, tenth(ent - used_));
    closingMemo.set(key, out);
    return out;
  };

  return types.map(t => {
    const fullQuota = quotaFor(t, year, history);
    const quota = earnedQuota(t, fullQuota, year, asOf, joining);
    const carried = carriedInto(t, year, asOf);
    const u = usedIn(t.id, year);
    const a = adjFor(t, year, asOf);
    const compOff = a.compActive + Math.min(a.compLapsed, u);
    const adjustments_ = tenth(a.manual + compOff + a.encashed);
    const entitlement = tenth(quota + carried + adjustments_);
    return {
      leaveType: t, quota, fullQuota, carriedForward: carried, adjustments: adjustments_, compOff: tenth(compOff), encashed: tenth(-a.encashed),
      used: u, remaining: t.isUnlimited ? null : Math.max(0, tenth(entitlement - u)), entitlement,
    };
  });
}

/**
 * Refuse leave that would take a balance below zero, year by year (leave
 * crossing New Year spends each year's own balance). `countPending` also
 * reserves the person's other pending requests of the same type.
 */
export async function assertBalance(orgId: string, userId: string, leaveType: LeaveType, byYear: Record<number, number>, opts: { excludeRequestId?: string; countPending: boolean }) {
  if (leaveType.isUnlimited) return;
  for (const [yStr, days] of Object.entries(byYear)) {
    const year = Number(yStr);
    const row = (await computeBalances(orgId, userId, year)).find(b => b.leaveType.id === leaveType.id);
    if (!row) continue;
    let reserved = 0;
    if (opts.countPending) {
      const pending = await prisma.leaveRequest.findMany({
        where: { orgId, userId, leaveTypeId: leaveType.id, status: 'PENDING', id: opts.excludeRequestId ? { not: opts.excludeRequestId } : undefined,
          startDate: { lt: new Date(Date.UTC(year + 1, 0, 1)) }, endDate: { gte: new Date(Date.UTC(year, 0, 1)) } },
      });
      for (const p of pending) reserved += (await splitByYear(orgId, p, leaveType))[year] ?? 0;
    }
    const available = tenth(row.entitlement - row.used - reserved);
    if (days > available) {
      const accrualNote = leaveType.accrual === 'MONTHLY' ? ' (earned monthly — only months so far count)' : '';
      throw new AppError(400, `Not enough ${leaveType.name} balance for ${year}: ${days} day${days === 1 ? '' : 's'} asked, ${Math.max(0, available)} available${reserved ? ` (${tenth(reserved)} already in pending requests)` : ''}${accrualNote}.`);
    }
  }
}

// ─── Rules ───────────────────────────────────────────────────────────────────

/**
 * Notice, longest request, back-dating and probation. `byHr` = HR applying
 * on someone's behalf: notice, back-dating and probation don't apply to them.
 */
export async function assertLeaveRules(orgId: string, userId: string, type: LeaveType, startDate: Date, days: number, byHr: boolean) {
  if (type.maxConsecutiveDays > 0 && days > type.maxConsecutiveDays) {
    throw new AppError(400, `${type.name} can be taken for at most ${type.maxConsecutiveDays} day${type.maxConsecutiveDays === 1 ? '' : 's'} at a time — split it into separate requests or use another leave type`);
  }
  if (byHr) return;
  const today = todayIn(await userTimezone(orgId, userId));
  const ahead = Math.round((startDate.getTime() - today.getTime()) / DAY);
  if (ahead < 0) {
    if (!type.allowBackdated) throw new AppError(400, `${type.name} can't be applied for past dates`);
    if (type.backdatedMaxDays > 0 && -ahead > type.backdatedMaxDays) throw new AppError(400, `${type.name} can be applied at most ${type.backdatedMaxDays} days after the date`);
  } else if (type.minNoticeDays > 0 && ahead < type.minNoticeDays) {
    throw new AppError(400, `${type.name} needs ${type.minNoticeDays} days' notice — the earliest start is ${new Date(today.getTime() + type.minNoticeDays * DAY).toISOString().slice(0, 10)}`);
  }
  if (!type.allowedDuringProbation) {
    const emp = await prisma.employee.findFirst({ where: { orgId, userId }, select: { probationEndDate: true, employmentStatus: true } });
    const onProbation = emp?.probationEndDate ? startDate.getTime() < emp.probationEndDate.getTime() : emp?.employmentStatus === 'PROBATION';
    if (onProbation) throw new AppError(400, `${type.name} isn't available during probation${emp?.probationEndDate ? ` (ends ${emp.probationEndDate.toISOString().slice(0, 10)})` : ''}`);
  }
}

/** A document must be attached before approval when the request is longer than the type's threshold. */
export async function documentMissing(type: LeaveType, requestId: string, days: number) {
  if (!(type.documentRequiredAfterDays > 0 && days > type.documentRequiredAfterDays)) return false;
  const n = await prisma.attachment.count({ where: { entityType: 'LEAVE_REQUEST', entityId: requestId } });
  return n === 0;
}

// ─── Approval flow ───────────────────────────────────────────────────────────

export const FLOW_LEVELS: Record<string, number> = { MANAGER: 1, MANAGER_HR: 2, TWO_LEVEL: 2 };
export const levelLabel = (flow: string, level: number) =>
  level === 1 ? 'Manager' : flow === 'MANAGER_HR' ? 'HR' : "Manager's manager";

/**
 * Whether a caller may decide a request at its current level.
 *   level 1 — anyone above the requester in the reporting chain, the approver they chose, or org-wide (HR/Admin)
 *   level 2, MANAGER_HR — org-wide only
 *   level 2, TWO_LEVEL — someone above the requester's direct manager, or org-wide
 * Nobody decides their own request, and nobody approves two steps of the same request.
 */
export function canDecideLeave(p: {
  callerId: string; requesterId: string; flow: string; level: number;
  reportUserIds: string[]; orgWide: boolean; managerUserId: string | null; approvedBy: string[];
  /** The approver the employee chose when applying; they may decide the first step. */
  sentToId?: string | null;
}) {
  if (p.callerId === p.requesterId) return false;
  if (p.approvedBy.includes(p.callerId)) return false;
  if (p.level <= 1) return p.orgWide || p.reportUserIds.includes(p.requesterId) || (!!p.sentToId && p.callerId === p.sentToId);
  if (p.flow === 'MANAGER_HR') return p.orgWide;
  return p.orgWide || (!!p.managerUserId && p.reportUserIds.includes(p.managerUserId));
}

/** Requester → their direct manager's user id (for TWO_LEVEL step 2). */
export async function managerUserIds(orgId: string, userIds: string[]) {
  if (!userIds.length) return new Map<string, string | null>();
  const emps = await prisma.employee.findMany({ where: { orgId, userId: { in: userIds } }, select: { userId: true, manager: { select: { userId: true } } } });
  return new Map(emps.map(e => [e.userId as string, e.manager?.userId ?? null]));
}
