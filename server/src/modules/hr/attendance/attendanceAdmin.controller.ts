// Attendance policy groups, holidays, the day register and admin corrections.
import { Response, NextFunction } from 'express';
import { z } from 'zod';
import { prisma } from '../../../utils/prisma';
import { isOrgWide } from '../../../middleware/requireAccess';
import { AuthRequest } from '../../../middleware/authenticate';
import { AppError } from '../../../middleware/errorHandler';
import { logAction } from '../../../utils/auditLog';
import { sseManager, SSEEvent } from '../../../utils/sse';
import { computeDays, periodSummary, summariseDays, ensureDefaultGroup, audit, parseDateOnly, dateKey, policyForUser, todayIn } from '../../../utils/attendanceRegister';
import { DEFAULT_LATE_BANDS } from '../../../utils/attendanceEngine';
import { getPermCtx } from '../../../utils/permissions';

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

// ─── Policy groups ───────────────────────────────────────────────────────────

const GroupSchema = z.object({
  name: z.string().min(1).max(80),
  isDefault: z.boolean().optional(),
  isActive: z.boolean().optional(),
  shiftStart: z.string().regex(HHMM).optional(),
  shiftEnd: z.string().regex(HHMM).optional(),
  timezone: z.string().nullable().optional(),
  graceMinutes: z.coerce.number().int().min(0).max(240).optional(),
  lateBands: z.array(z.object({ untilMinutes: z.number().int().min(1).nullable(), status: z.enum(['PRESENT', 'LATE', 'HALF_DAY', 'ABSENT']) })).min(1).max(6).optional(),
  minFullDayMinutes: z.coerce.number().int().min(0).max(1440).optional(),
  minHalfDayMinutes: z.coerce.number().int().min(0).max(1440).optional(),
  earlyDepartureGraceMinutes: z.coerce.number().int().min(0).max(240).optional(),
  earlyDepartureStatus: z.enum(['NONE', 'HALF_DAY']).optional(),
  overtimeAfterMinutes: z.coerce.number().int().min(0).max(240).optional(),
  overtimeMinMinutes: z.coerce.number().int().min(0).max(480).optional(),
  lateAllowedPerMonth: z.coerce.number().int().min(0).max(31).optional(),
  lateConversionEvery: z.coerce.number().int().min(1).max(31).optional(),
  lateConversionUnit: z.enum(['HALF_DAY', 'LOP', 'NONE']).optional(),
  lateWaivedIfHoursMet: z.boolean().optional(),
  lateWarningEnabled: z.boolean().optional(),
  lateWarningLimit: z.coerce.number().int().min(1).max(31).optional(),
  lateWarningAction: z.enum(['HALF_DAY', 'ABSENT']).optional(),
  earlyCheckoutReasonEnabled: z.boolean().optional(),
  earlyCheckoutReasonMinutes: z.coerce.number().int().min(0).max(720).optional(),
  weeklyOffs: z.array(z.number().int().min(0).max(6)).optional(),
  assumeShiftEndOnMissingCheckout: z.boolean().optional(),
  applicability: z.object({ departmentIds: z.array(z.string()).optional(), locationIds: z.array(z.string()).optional(), employmentTypes: z.array(z.string()).optional(), userIds: z.array(z.string()).optional() }).nullable().optional(),
});

export async function listGroups(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    await ensureDefaultGroup(orgId);
    const groups = await prisma.attendancePolicyGroup.findMany({ where: { orgId }, orderBy: [{ isDefault: 'desc' }, { name: 'asc' }] });
    res.json({ groups, defaultLateBands: DEFAULT_LATE_BANDS });
  } catch (err) { next(err); }
}

export async function saveGroup(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const data = GroupSchema.parse(req.body);
    if (data.lateBands) {
      const ordered = data.lateBands.every((b, i) => i === data.lateBands!.length - 1 ? true : b.untilMinutes != null && (i === 0 || b.untilMinutes > (data.lateBands![i - 1].untilMinutes ?? 0)));
      if (!ordered || data.lateBands[data.lateBands.length - 1].untilMinutes !== null) throw new AppError(400, 'Late bands must be in increasing order and the last band must be "and after"');
    }
    const id = req.params.id;
    // Check the group is ours *before* writing anything — updating by id alone
    // and checking afterwards let one organisation overwrite another's group.
    if (id && !(await prisma.attendancePolicyGroup.findFirst({ where: { id, orgId }, select: { id: true } }))) {
      throw new AppError(404, 'Policy group not found');
    }
    const payload: any = { ...data, applicability: data.applicability === null ? undefined : data.applicability };
    const group = await prisma.$transaction(async tx => {
      if (data.isDefault) await tx.attendancePolicyGroup.updateMany({ where: { orgId, ...(id ? { id: { not: id } } : {}) }, data: { isDefault: false } });
      return id
        ? tx.attendancePolicyGroup.update({ where: { id }, data: payload })
        : tx.attendancePolicyGroup.create({ data: { orgId, ...payload } });
    });
    logAction(req.user!.id, id ? 'UPDATE' : 'CREATE', 'AttendancePolicyGroup', group.id, data);
    res.json(group);
  } catch (err) { next(err); }
}

export async function deleteGroup(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const g = await prisma.attendancePolicyGroup.findFirst({ where: { id: req.params.id, orgId: req.user!.orgId } });
    if (!g) throw new AppError(404, 'Policy group not found');
    if (g.isDefault) throw new AppError(400, 'Make another group the default first');
    await prisma.attendancePolicyGroup.update({ where: { id: g.id }, data: { isActive: false } });
    res.json({ ok: true });
  } catch (err) { next(err); }
}

/** GET /hr/attendance/policy-groups/mine — the caller's effective policy (for the Attendance page hints) */
export async function myPolicy(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const { policy, group } = await policyForUser(req.user!.orgId, req.user!.id);
    res.json({ ...policy, groupName: group.name });
  } catch (err) { next(err); }
}

// ─── Holidays ────────────────────────────────────────────────────────────────

const HolidaySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  name: z.string().min(1).max(80),
  locationIds: z.array(z.string()).optional(),
  isOptional: z.boolean().optional(),
});

export async function listHolidays(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const year = Number(req.query.year) || new Date().getUTCFullYear();
    const rows = await prisma.holiday.findMany({ where: { orgId: req.user!.orgId, date: { gte: new Date(Date.UTC(year, 0, 1)), lt: new Date(Date.UTC(year + 1, 0, 1)) } }, orderBy: { date: 'asc' } });
    res.json(rows);
  } catch (err) { next(err); }
}

export async function saveHoliday(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const data = HolidaySchema.parse(req.body);
    const payload = { date: parseDateOnly(data.date), name: data.name, locationIds: data.locationIds ?? [], isOptional: data.isOptional ?? false };
    if (req.params.id) {
      // Check ownership BEFORE writing — the old code updated by id first and
      // only then compared orgId, so another org's holiday was already changed.
      const existing = await prisma.holiday.findFirst({ where: { id: req.params.id, orgId }, select: { id: true } });
      if (!existing) throw new AppError(404, 'Holiday not found');
      return res.json(await prisma.holiday.update({ where: { id: existing.id }, data: payload }));
    }
    res.json(await prisma.holiday.create({ data: { orgId, ...payload } }));
  } catch (err) { next(err); }
}

export async function deleteHoliday(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const h = await prisma.holiday.findFirst({ where: { id: req.params.id, orgId: req.user!.orgId } });
    if (!h) throw new AppError(404, 'Holiday not found');
    await prisma.holiday.delete({ where: { id: h.id } });
    res.json({ ok: true });
  } catch (err) { next(err); }
}

/** POST /hr/attendance/holidays/bulk — [{date,name}] */
export async function bulkHolidays(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const rows = z.array(HolidaySchema).min(1).max(100).parse(req.body);
    const orgId = req.user!.orgId;
    await prisma.holiday.createMany({ data: rows.map(r => ({ orgId, date: parseDateOnly(r.date), name: r.name, locationIds: r.locationIds ?? [], isOptional: r.isOptional ?? false })), skipDuplicates: true });
    res.json({ ok: true, count: rows.length });
  } catch (err) { next(err); }
}

// ─── Register (days) ─────────────────────────────────────────────────────────

function rangeFromQuery(q: Record<string, string>) {
  if (q.from && q.to) return { from: parseDateOnly(q.from), to: parseDateOnly(q.to) };
  const [y, m] = (q.month || new Date().toISOString().slice(0, 7)).split('-').map(Number);
  return { from: new Date(Date.UTC(y, m - 1, 1)), to: new Date(Date.UTC(y, m, 0)) };
}

/** GET /hr/attendance/register?month=YYYY-MM[&userId=] — managers: everyone (or one user); others: self */
export async function register(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const isManager = await isOrgWide(req, 'hr.attendance.read');
    const q = req.query as Record<string, string>;
    const { from, to } = rangeFromQuery(q);
    if (to.getTime() - from.getTime() > 62 * 86_400_000) throw new AppError(400, 'Range too large (max 62 days)');
    const sel = { id: true, name: true, avatarUrl: true, department: true } as const;
    let list;
    if (isManager) {
      const users = !q.userId
        ? await prisma.user.findMany({ where: { orgId, isActive: true, role: { not: 'EMPLOYEE' } }, select: sel, orderBy: { name: 'asc' } })
        : await prisma.user.findMany({ where: { orgId, id: q.userId }, select: sel });
      const includeEmployees = !q.userId && q.includeEmployees === '1';
      list = includeEmployees ? await prisma.user.findMany({ where: { orgId, isActive: true }, select: sel, orderBy: { name: 'asc' } }) : users;
    } else {
      // A TL / manager sees their reports (scope=team); everyone else only themselves.
      const team = (await getPermCtx(req.user!)).reportUserIds;
      if (q.userId && q.userId !== req.user!.id && !team.includes(q.userId)) throw new AppError(403, 'You can only see your own team');
      const ids = q.userId ? [q.userId] : q.scope === 'team' && team.length ? team : [req.user!.id];
      list = await prisma.user.findMany({ where: { orgId, id: { in: ids }, ...(ids.length > 1 ? { isActive: true } : {}) }, select: sel, orderBy: { name: 'asc' } });
    }
    // One pass per person (it used to run twice: once for the days, again for the summary),
    // a few people at a time instead of strictly one after another.
    const rows: any[] = new Array(list.length);
    let next_ = 0;
    const worker = async () => {
      for (let i = next_++; i < list.length; i = next_++) {
        const u = list[i];
        const { days, group, policy } = await computeDays(orgId, u.id, from, to);
        // Days that haven't finished yet: after today, or today while the person
        // hasn't come in or is still checked in. The engine calls them Absent;
        // the register shows them as pending and leaves them out of the totals
        // (payroll likewise assumes future days paid). HR corrections still count.
        // Weekly offs, holidays and approved leave ahead still show; only the
        // "Absent" the engine gives an unfinished day is replaced.
        const cutoff = todayIn(policy.timezone).getTime();
        const todayOpen = (d: any) => d.date.getTime() === cutoff && (d.status === 'ABSENT' || (!!d.firstInAt && !d.lastOutAt));
        const isPending = (d: any) => d.source !== 'MANUAL' && ((d.date.getTime() > cutoff && d.status === 'ABSENT') || todayOpen(d));
        const counted = days.filter(d => d.source === 'MANUAL' || (d.date.getTime() <= cutoff && !todayOpen(d)));
        const summary = { ...summariseDays(policy, counted), policyGroupName: group.name };
        rows[i] = { user: u, policyGroup: group.name, days: days.map(d => ({ date: dateKey(d.date), status: d.status, pending: isPending(d), source: d.source, paidFraction: Number(d.paidFraction), workedMinutes: d.workedMinutes, lateMinutes: d.lateMinutes, earlyMinutes: d.earlyMinutes, overtimeMinutes: d.overtimeMinutes, firstInAt: d.firstInAt, lastOutAt: d.lastOutAt, reason: d.reason, notes: d.notes, leaveRequestId: d.leaveRequestId })), summary };
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, list.length) }, worker));
    res.json({ from: dateKey(from), to: dateKey(to), rows });
  } catch (err) { next(err); }
}

/** GET /hr/attendance/summary?userId&from&to — period figures for one user (payroll uses the same function) */
export async function summary(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const q = req.query as Record<string, string>;
    const { from, to } = rangeFromQuery(q);
    let userId = req.user!.id;
    if (q.userId && q.userId !== userId) {
      const allowed = (await isOrgWide(req, 'hr.attendance.read')) || (await getPermCtx(req.user!)).reportUserIds.includes(q.userId);
      if (allowed) userId = q.userId;
    }
    res.json(await periodSummary(req.user!.orgId, userId, from, to));
  } catch (err) { next(err); }
}

// ─── Admin corrections ───────────────────────────────────────────────────────

const MarkSchema = z.object({
  userId: z.string(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  status: z.enum(['PRESENT', 'LATE', 'HALF_DAY', 'ABSENT', 'LEAVE', 'UNPAID_LEAVE', 'WFH', 'HOLIDAY', 'WEEK_OFF', 'LOP']),
  /** Optional new punch times (ISO). Applied to the day's first/last record or a MANUAL record is created. */
  checkInAt: z.string().datetime().nullable().optional(),
  checkOutAt: z.string().datetime().nullable().optional(),
  notes: z.string().max(500).optional(),
  reason: z.string().min(1).max(500),
});

const PAID: Record<string, number> = { PRESENT: 1, LATE: 1, WFH: 1, LEAVE: 1, HOLIDAY: 1, WEEK_OFF: 1, HALF_DAY: 0.5, ABSENT: 0, UNPAID_LEAVE: 0, LOP: 0 };

/** POST /hr/attendance/days — mark, correct or regularise one day (managers). Audited. */
export async function markDay(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const data = MarkSchema.parse(req.body);
    const target = await prisma.user.findFirst({ where: { id: data.userId, orgId } });
    if (!target) throw new AppError(404, 'User not found');
    const date = parseDateOnly(data.date);

    // Make sure a computed row exists so "before" is meaningful
    await computeDays(orgId, data.userId, date, date);
    const before = await prisma.attendanceDay.findUnique({ where: { userId_date: { userId: data.userId, date } } });

    // Optional time edits → attendance record
    if (data.checkInAt !== undefined || data.checkOutAt !== undefined) {
      const rec = await prisma.attendanceRecord.findFirst({ where: { orgId, userId: data.userId, date }, orderBy: { checkInAt: 'asc' } });
      const recBefore = rec ? { checkInAt: rec.checkInAt, checkOutAt: rec.checkOutAt } : null;
      const times = { ...(data.checkInAt !== undefined ? { checkInAt: data.checkInAt ? new Date(data.checkInAt) : null } : {}), ...(data.checkOutAt !== undefined ? { checkOutAt: data.checkOutAt ? new Date(data.checkOutAt) : null } : {}) };
      const saved = rec
        ? await prisma.attendanceRecord.update({ where: { id: rec.id }, data: { ...times, notes: data.notes ?? rec.notes } })
        : await prisma.attendanceRecord.create({ data: { orgId, userId: data.userId, date, source: 'MANUAL', notes: data.notes, checkInAt: times.checkInAt ?? null, checkOutAt: times.checkOutAt ?? null } });
      await audit(orgId, req.user!.id, { userId: data.userId, date, entityType: 'ATTENDANCE_RECORD', entityId: saved.id, action: 'TIME_EDIT', before: recBefore, after: { checkInAt: saved.checkInAt, checkOutAt: saved.checkOutAt }, reason: data.reason });
    }

    const action = !before || before.status === 'ABSENT' ? 'REGULARISE' : before.source === 'MANUAL' ? 'CORRECT' : 'MARK';
    const after = await prisma.attendanceDay.upsert({
      where: { userId_date: { userId: data.userId, date } },
      create: { orgId, userId: data.userId, date, status: data.status, source: 'MANUAL', paidFraction: PAID[data.status], notes: data.notes, reason: `Set by ${req.user!.email}`, updatedBy: req.user!.id },
      update: { status: data.status, source: 'MANUAL', paidFraction: PAID[data.status], notes: data.notes, reason: `Set by ${req.user!.email}: ${data.reason}`, updatedBy: req.user!.id },
    });
    await audit(orgId, req.user!.id, { userId: data.userId, date, entityType: 'ATTENDANCE_DAY', entityId: after.id, action, before: before ? { status: before.status, source: before.source, paidFraction: before.paidFraction, notes: before.notes } : null, after: { status: after.status, source: 'MANUAL', paidFraction: after.paidFraction, notes: after.notes }, reason: data.reason });
    logAction(req.user!.id, 'UPDATE', 'AttendanceDay', after.id, { action, userId: data.userId, date: data.date, status: data.status });
    sseManager.broadcastAll(orgId, SSEEvent.ATTENDANCE_UPDATED, { userId: data.userId, type: 'corrected' });
    res.json(after);
  } catch (err) { next(err); }
}

/** DELETE /hr/attendance/days/:userId/:date — drop a manual override so the engine recomputes the day */
export async function resetDay(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const date = parseDateOnly(req.params.date);
    const before = await prisma.attendanceDay.findFirst({ where: { orgId, userId: req.params.userId, date, source: 'MANUAL' } });
    if (!before) throw new AppError(404, 'No manual entry for that day');
    await prisma.attendanceDay.delete({ where: { id: before.id } });
    const { days } = await computeDays(orgId, req.params.userId, date, date);
    await audit(orgId, req.user!.id, { userId: req.params.userId, date, entityType: 'ATTENDANCE_DAY', entityId: days[0]?.id, action: 'CORRECT', before: { status: before.status, source: 'MANUAL' }, after: { status: days[0]?.status, source: 'COMPUTED' }, reason: (req.body?.reason as string) || 'Reverted to computed' });
    res.json(days[0]);
  } catch (err) { next(err); }
}

/** GET /hr/attendance/audit?userId=&limit= — modification history (managers; employees see their own) */
export async function auditHistory(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const q = req.query as Record<string, string>;
    const isManager = await isOrgWide(req, 'hr.attendance.read');
    const userId = isManager ? q.userId : req.user!.id;
    const rows = await prisma.attendanceAudit.findMany({
      where: { orgId: req.user!.orgId, ...(userId ? { userId } : {}) },
      include: { changer: { select: { id: true, name: true } }, user: { select: { id: true, name: true } } },
      orderBy: { changedAt: 'desc' }, take: Math.min(200, Number(q.limit) || 50),
    });
    res.json(rows);
  } catch (err) { next(err); }
}
