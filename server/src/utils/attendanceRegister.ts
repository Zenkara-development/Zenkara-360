// ─── Attendance register: DB glue around attendanceEngine ────────────────────
//
// computeDays() derives AttendanceDay rows for a user/range from check-in/out
// records, approved leave, holidays and the user's policy group, persisting
// COMPUTED rows and leaving MANUAL ones untouched. periodSummary() is what
// payroll calls.

import { prisma } from './prisma';
import {
  evaluateDay, summarise, pickGroup, DEFAULT_POLICY, DEFAULT_LATE_BANDS,
  type Policy, type DayStatus, type PeriodSummary, type Session,
} from './attendanceEngine';

const DAY = 86_400_000;
export const utcDate = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d));
export const dateKey = (d: Date) => d.toISOString().slice(0, 10);
export const parseDateOnly = (s: string) => { const [y, m, d] = s.split('-').map(Number); return utcDate(y, m - 1, d); };

// ─── Local calendar dates ────────────────────────────────────────────────────
// Attendance days are calendar dates in the organisation's (or the policy
// group's) time zone, stored as UTC midnight of that date. Using the server's
// UTC date put early-morning check-ins in India (before 05:30) on yesterday.

/** "YYYY-MM-DD" of an instant as seen in a time zone. Falls back to UTC for a bad zone name. */
export function localDateKey(d: Date, tz: string | null | undefined): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  } catch {
    return dateKey(d);
  }
}
/** Today's calendar date (UTC midnight) in a time zone. */
export const todayIn = (tz: string | null | undefined, now = new Date()) => parseDateOnly(localDateKey(now, tz));

/**
 * The attendance day a check-in at `at` belongs to: the shift's start date.
 *
 * For a day shift that is simply today. A shift that crosses midnight
 * (22:00–06:00) started yesterday for anyone checking in during the small
 * hours, so a 00:15 check-in counts as yesterday's shift (135 min late), not
 * as an absence yesterday plus a very late arrival today. The cut-off is
 * halfway through the gap between shift end and the next start (14:00 for
 * 22:00–06:00), so an early arrival for tonight's shift still counts tonight.
 */
export function shiftDateFor(policy: { shiftStart: string; shiftEnd: string; timezone: string }, at = new Date()): Date {
  const toMin = (s: string) => { const [h, m] = s.split(':').map(Number); return (h || 0) * 60 + (m || 0); };
  const start = toMin(policy.shiftStart), end = toMin(policy.shiftEnd);
  const today = todayIn(policy.timezone, at);
  if (end > start) return today; // ends the same day
  const gap = start - end; // off-duty minutes between end and next start
  const cutoff = end + Math.floor(gap / 2);
  let local: number;
  try {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: policy.timezone || 'UTC', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(at);
    local = (Number(parts.find(p => p.type === 'hour')?.value ?? 0) % 24) * 60 + Number(parts.find(p => p.type === 'minute')?.value ?? 0);
  } catch {
    local = at.getUTCHours() * 60 + at.getUTCMinutes();
  }
  return local < cutoff ? new Date(today.getTime() - 86_400_000) : today;
}

/** The organisation's time zone (Organization.timezone, default UTC). */
export async function orgTimezone(orgId: string): Promise<string> {
  const org = await prisma.organization.findUnique({ where: { id: orgId }, select: { timezone: true } });
  return org?.timezone || 'UTC';
}
/** A person's attendance time zone: their policy group's, else the organisation's. */
export async function userTimezone(orgId: string, userId: string): Promise<string> {
  return (await policyForUser(orgId, userId)).policy.timezone || 'UTC';
}

export function toPolicy(g: any, orgTz: string): Policy {
  return {
    id: g.id, shiftStart: g.shiftStart, shiftEnd: g.shiftEnd, timezone: g.timezone || orgTz || 'UTC',
    graceMinutes: g.graceMinutes, lateBands: g.lateBands ?? DEFAULT_LATE_BANDS,
    minFullDayMinutes: g.minFullDayMinutes, minHalfDayMinutes: g.minHalfDayMinutes,
    earlyDepartureGraceMinutes: g.earlyDepartureGraceMinutes, earlyDepartureStatus: g.earlyDepartureStatus,
    overtimeAfterMinutes: g.overtimeAfterMinutes, overtimeMinMinutes: g.overtimeMinMinutes,
    lateAllowedPerMonth: g.lateAllowedPerMonth, lateConversionEvery: g.lateConversionEvery, lateConversionUnit: g.lateConversionUnit,
    weeklyOffs: g.weeklyOffs ?? [0, 6], assumeShiftEndOnMissingCheckout: g.assumeShiftEndOnMissingCheckout,
    lateWaivedIfHoursMet: !!g.lateWaivedIfHoursMet,
    lateWarningEnabled: !!g.lateWarningEnabled, lateWarningLimit: g.lateWarningLimit ?? 3, lateWarningAction: g.lateWarningAction ?? 'HALF_DAY',
    earlyCheckoutReasonEnabled: !!g.earlyCheckoutReasonEnabled, earlyCheckoutReasonMinutes: g.earlyCheckoutReasonMinutes ?? 10,
  };
}

/** Every org gets a default 9–6 group. */
export async function ensureDefaultGroup(orgId: string) {
  const existing = await prisma.attendancePolicyGroup.findFirst({ where: { orgId, isDefault: true } });
  if (existing) return existing;
  const any = await prisma.attendancePolicyGroup.findFirst({ where: { orgId } });
  if (any) return prisma.attendancePolicyGroup.update({ where: { id: any.id }, data: { isDefault: true } });
  return prisma.attendancePolicyGroup.create({ data: { orgId, name: 'Standard (9:00 – 18:00)', isDefault: true, lateBands: DEFAULT_LATE_BANDS as any } });
}

async function employeeCtx(orgId: string, userId: string) {
  const emp = await prisma.employee.findFirst({ where: { orgId, userId }, select: { departmentId: true, locationId: true, employmentType: true } });
  return { userId, departmentId: emp?.departmentId ?? null, locationId: emp?.locationId ?? null, employmentType: emp?.employmentType ?? null };
}

export async function policyForUser(orgId: string, userId: string): Promise<{ policy: Policy; group: any; locationId: string | null }> {
  const [org, groups, ctx] = await Promise.all([
    prisma.organization.findUnique({ where: { id: orgId }, select: { timezone: true } }),
    prisma.attendancePolicyGroup.findMany({ where: { orgId } }),
    employeeCtx(orgId, userId),
  ]);
  let group = pickGroup(groups, ctx);
  if (!group) group = await ensureDefaultGroup(orgId);
  return { policy: toPolicy(group, org?.timezone ?? 'UTC'), group, locationId: ctx.locationId };
}

/** Which calendar day a session belongs to: its own `date` column. */
export async function computeDays(orgId: string, userId: string, from: Date, to: Date, opts: { persist?: boolean } = { persist: true }) {
  const { policy, group, locationId } = await policyForUser(orgId, userId);
  // Late warnings count from the 1st of the month, so a range starting mid-month
  // is evaluated from the month start (only the asked-for days are returned).
  const warn = !!policy.lateWarningEnabled;
  const warnLimit = Math.max(1, policy.lateWarningLimit ?? 3);
  const warnAbsent = policy.lateWarningAction === 'ABSENT';
  const asked = from;
  if (warn) from = utcDate(from.getUTCFullYear(), from.getUTCMonth(), 1);
  const latesInMonth = new Map<string, number>();
  const [records, leaves, holidays, manual] = await Promise.all([
    prisma.attendanceRecord.findMany({ where: { orgId, userId, date: { gte: from, lte: to } }, orderBy: { checkInAt: 'asc' } }),
    prisma.leaveRequest.findMany({ where: { orgId, userId, status: 'APPROVED', startDate: { lte: to }, endDate: { gte: from } }, include: { leaveType: true } }),
    prisma.holiday.findMany({ where: { orgId, date: { gte: from, lte: to } } }),
    // All stored rows: MANUAL ones win; COMPUTED ones let us skip rewriting unchanged days.
    prisma.attendanceDay.findMany({ where: { orgId, userId, date: { gte: from, lte: to } } }),
  ]);
  // Approved WFH / on-duty requests. Tolerates the table not existing yet
  // (database behind on migrations) so the register keeps working.
  const approvedReqs = await prisma.attendanceRequest.findMany({
    where: { orgId, userId, status: 'APPROVED', type: { in: ['WFH', 'ON_DUTY'] }, date: { gte: from, lte: to } },
    select: { date: true, type: true },
  }).catch(() => [] as { date: Date; type: string }[]);
  const manualByDate = new Map(manual.filter(m => m.source === 'MANUAL').map(m => [dateKey(m.date), m]));
  const storedByDate = new Map(manual.filter(m => m.source !== 'MANUAL').map(m => [dateKey(m.date), m]));
  const out: any[] = [];
  for (let t = from.getTime(); t <= to.getTime(); t += DAY) {
    const date = new Date(t); const key = dateKey(date);
    const keep = t >= asked.getTime();
    const existingManual = manualByDate.get(key);
    if (existingManual) {
      // A day HR marked Late by hand still uses up a warning.
      if (warn && existingManual.status === 'LATE') latesInMonth.set(key.slice(0, 7), (latesInMonth.get(key.slice(0, 7)) ?? 0) + 1);
      if (keep) out.push(existingManual);
      continue;
    }
    const sessions: Session[] = records.filter(r => dateKey(r.date) === key).map(r => ({ checkInAt: r.checkInAt, checkOutAt: r.checkOutAt, source: r.source }));
    const leave = leaves.find(l => l.startDate.getTime() <= t && l.endDate.getTime() >= t);
    const holiday = holidays.find(h => dateKey(h.date) === key && (h.locationIds.length === 0 || (locationId && h.locationIds.includes(locationId))));
    const wfh = records.some(r => dateKey(r.date) === key && r.notes?.toUpperCase().includes('WFH'))
      || approvedReqs.some(r => r.type === 'WFH' && dateKey(r.date) === key);
    const onDuty = approvedReqs.some(r => r.type === 'ON_DUTY' && dateKey(r.date) === key);
    const res = evaluateDay(policy, {
      date, sessions, wfh, onDuty,
      holiday: holiday ? { name: holiday.name, isOptional: holiday.isOptional } : null,
      leave: leave ? { days: Number(leave.days), halfDay: leave.halfDay, halfDayPeriod: leave.halfDayPeriod, isPaid: leave.leaveType.isPaid, leaveTypeName: leave.leaveType.name, requestId: leave.id } : null,
    });
    // Late warnings: the n-th Late day of the month is warning n; past the limit
    // that day counts as a half day (or absent), as HR chose for the group.
    let lateWarning: { number: number; limit: number; converted: boolean } | null = null;
    if (warn && res.status === 'LATE') {
      const n = (latesInMonth.get(key.slice(0, 7)) ?? 0) + 1;
      latesInMonth.set(key.slice(0, 7), n);
      lateWarning = { number: n, limit: warnLimit, converted: n > warnLimit };
      if (n > warnLimit) {
        res.status = warnAbsent ? 'ABSENT' : 'HALF_DAY';
        res.paidFraction = warnAbsent ? 0 : 0.5;
        res.reason = `Late arrival ${n} this month, over the ${warnLimit}-warning limit: counted as ${warnAbsent ? 'absent' : 'half day'} (${res.reason})`;
      } else {
        res.reason = `${res.reason} · late warning ${n} of ${warnLimit}`;
      }
    }
    if (!keep) {
      // Before the asked-for range: only needed for the warning count. Saved
      // like any other day so the register stays consistent, but not returned.
      if (opts.persist) {
        const before = storedByDate.get(key);
        const row0 = {
          orgId, userId, date, status: res.status as any, source: 'COMPUTED', policyGroupId: group.id,
          firstInAt: res.firstInAt, lastOutAt: res.lastOutAt, workedMinutes: res.workedMinutes, lateMinutes: res.lateMinutes,
          earlyMinutes: res.earlyMinutes, overtimeMinutes: res.overtimeMinutes, paidFraction: res.paidFraction,
          leaveRequestId: res.leaveRequestId ?? null, reason: res.reason,
        };
        if (!before || !sameDay(before, row0)) await prisma.attendanceDay.upsert({ where: { userId_date: { userId, date } }, create: row0, update: { ...row0, notes: undefined, updatedBy: undefined } });
      }
      continue;
    }
    const row = {
      orgId, userId, date, status: res.status as any, source: 'COMPUTED', policyGroupId: group.id,
      firstInAt: res.firstInAt, lastOutAt: res.lastOutAt, workedMinutes: res.workedMinutes, lateMinutes: res.lateMinutes,
      earlyMinutes: res.earlyMinutes, overtimeMinutes: res.overtimeMinutes, paidFraction: res.paidFraction,
      leaveRequestId: res.leaveRequestId ?? null, reason: res.reason,
    };
    const stored = storedByDate.get(key);
    if (stored && sameDay(stored, row)) {
      out.push(lateWarning ? { ...stored, lateWarning } : stored); // unchanged — no write (the register used to rewrite every day on every view)
    } else if (opts.persist) {
      const saved = await prisma.attendanceDay.upsert({ where: { userId_date: { userId, date } }, create: row, update: { ...row, notes: undefined, updatedBy: undefined } });
      out.push(lateWarning ? { ...saved, lateWarning } : saved);
    } else out.push(lateWarning ? { ...row, lateWarning } : row);
  }
  return { days: out, policy, group };
}

const tms = (d: Date | null | undefined) => (d ? d.getTime() : null);
/** Does a stored COMPUTED row already hold what the engine just worked out? */
function sameDay(a: any, b: any) {
  return a.status === b.status && Number(a.paidFraction) === Number(b.paidFraction)
    && a.workedMinutes === b.workedMinutes && a.lateMinutes === b.lateMinutes && a.earlyMinutes === b.earlyMinutes
    && a.overtimeMinutes === b.overtimeMinutes && tms(a.firstInAt) === tms(b.firstInAt) && tms(a.lastOutAt) === tms(b.lastOutAt)
    && (a.leaveRequestId ?? null) === (b.leaveRequestId ?? null) && (a.reason ?? null) === (b.reason ?? null)
    && (a.policyGroupId ?? null) === (b.policyGroupId ?? null);
}

/** Period figures from rows computeDays already returned (no second pass over the database). */
export function summariseDays(policy: Policy, days: any[]) {
  return summarise(policy, days.map(d => ({ status: d.status as DayStatus, paidFraction: Number(d.paidFraction), overtimeMinutes: d.overtimeMinutes })));
}

export async function periodSummary(orgId: string, userId: string, from: Date, to: Date): Promise<PeriodSummary & { policyGroupName: string }> {
  const { days, policy, group } = await computeDays(orgId, userId, from, to);
  const s = summarise(policy, days.map(d => ({ status: d.status as DayStatus, paidFraction: Number(d.paidFraction), overtimeMinutes: d.overtimeMinutes })));
  return { ...s, policyGroupName: group.name };
}

/**
 * What payroll consumes. Days after today (a run started before the period
 * ends) have no punches yet, so they are assumed paid rather than absent; the
 * count is returned so the review screen can warn about it.
 */
export async function payrollSummary(orgId: string, userId: string, from: Date, to: Date, today = new Date(), opts: { paidUntil?: Date } = {}) {
  const { days, policy, group } = await computeDays(orgId, userId, from, to);
  const cutoff = todayIn(policy.timezone, today);
  let futureDaysAssumedPaid = 0, daysAfterLeaving = 0;
  const rows = days.map(d => {
    const future = d.date.getTime() > cutoff.getTime();
    // Working days after a leaver's last day are unpaid, including ones still
    // ahead when payroll is run before the month ends.
    if (opts.paidUntil && d.date.getTime() > opts.paidUntil.getTime() && (d.status === 'ABSENT' || (future && d.source !== 'MANUAL' && d.status !== 'WEEK_OFF' && d.status !== 'HOLIDAY'))) {
      daysAfterLeaving++;
      return { status: 'LOP' as DayStatus, paidFraction: 0, overtimeMinutes: 0 };
    }
    if (future && d.source !== 'MANUAL' && d.status === 'ABSENT') { futureDaysAssumedPaid++; return { status: 'PRESENT' as DayStatus, paidFraction: 1, overtimeMinutes: 0 }; }
    return { status: d.status as DayStatus, paidFraction: Number(d.paidFraction), overtimeMinutes: d.overtimeMinutes };
  });
  const s = summarise(policy, rows);
  const manualCorrections = days.filter(d => d.source === 'MANUAL').length;
  // Pending leave in the period: those days count as absent (LOP) until the
  // request is decided, so the run review shows them as a warning.
  const pending = await prisma.leaveRequest.findMany({
    where: { orgId, userId, status: 'PENDING', startDate: { lte: to }, endDate: { gte: from } },
    select: { days: true },
  });
  const pendingLeaveDays = pending.reduce((n, r) => n + Number(r.days), 0);
  return { ...s, policyGroupName: group.name, futureDaysAssumedPaid, manualCorrections, daysAfterLeaving, pendingLeaveDays };
}

export async function audit(orgId: string, changedBy: string, entry: { userId: string; date?: Date | null; entityType: string; entityId?: string | null; action: string; before?: any; after?: any; reason?: string | null }) {
  return prisma.attendanceAudit.create({ data: { orgId, changedBy, userId: entry.userId, date: entry.date ?? null, entityType: entry.entityType, entityId: entry.entityId ?? null, action: entry.action, before: entry.before ?? undefined, after: entry.after ?? undefined, reason: entry.reason ?? null } });
}

export { DEFAULT_POLICY };

/**
 * How many leave days a request really takes: calendar days minus the
 * person's weekly offs (from their attendance policy group) and the
 * mandatory holidays at their location. A half day is 0.5 and must fall on a
 * working day. Returns 0 when the range holds no working day at all.
 */
export async function countLeaveDays(
  orgId: string, userId: string, start: Date, end: Date, halfDay: boolean,
  opts: { sandwich?: boolean } = {},
): Promise<{ days: number; skipped: { date: string; why: string }[]; byYear: Record<number, number> }> {
  const { policy, locationId } = await policyForUser(orgId, userId);
  const holidays = await prisma.holiday.findMany({ where: { orgId, isOptional: false, date: { gte: start, lte: end } } });
  const list: { key: string; year: number; off: string | null }[] = [];
  for (let t = start.getTime(); t <= end.getTime(); t += DAY) {
    const d = new Date(t);
    const key = dateKey(d);
    const hol = holidays.find(h => dateKey(h.date) === key && (h.locationIds.length === 0 || (locationId && h.locationIds.includes(locationId))));
    list.push({ key, year: d.getUTCFullYear(), off: hol ? hol.name : policy.weeklyOffs.includes(d.getUTCDay()) ? 'Weekly off' : null });
  }
  // Sandwich rule: offs between the first and last working day of the leave count too.
  const firstWork = list.findIndex(x => !x.off);
  let lastWork = -1; for (let k = list.length - 1; k >= 0; k--) if (!list[k].off) { lastWork = k; break; }
  const skipped: { date: string; why: string }[] = [];
  const byYear: Record<number, number> = {};
  let counted = 0;
  list.forEach((x, k) => {
    const sandwiched = opts.sandwich && x.off && firstWork >= 0 && k > firstWork && k < lastWork;
    if (x.off && !sandwiched) { skipped.push({ date: x.key, why: x.off }); return; }
    counted++; byYear[x.year] = (byYear[x.year] ?? 0) + 1;
  });
  if (halfDay) {
    const y = list[0]?.year ?? start.getUTCFullYear();
    return counted > 0 ? { days: 0.5, skipped, byYear: { [y]: 0.5 } } : { days: 0, skipped, byYear: {} };
  }
  return { days: counted, skipped, byYear };
}
