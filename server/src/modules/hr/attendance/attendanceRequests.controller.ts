// Attendance requests raised by the employee and decided up the reporting line:
//   MISSED_PUNCH — forgot to check in/out; approval creates or fixes the session
//   WFH          — worked from home; approval makes a no-punch day count as WFH
//   ON_DUTY      — client visit / travel; approval makes a no-punch day PRESENT
//   EARLY_CHECKOUT — permission to leave before the shift ends (sent to the
//                  reporting manager and HR); once approved, checking out from
//                  the approved time needs no reason (see checkOut)
// Deciders: anyone above the requester (Employee.managerId chain), or an
// org-wide approver (hr.attendance.update at ALL). Nobody decides their own.
import { Response, NextFunction } from 'express';
import { z } from 'zod';
import { prisma } from '../../../utils/prisma';
import { isOrgWide } from '../../../middleware/requireAccess';
import { AuthRequest } from '../../../middleware/authenticate';
import { AppError } from '../../../middleware/errorHandler';
import { logAction } from '../../../utils/auditLog';
import { sseManager, SSEEvent } from '../../../utils/sse';
import { isMissingTable } from '../../../utils/designationLadder';
import { createNotification } from '../../notifications/notifications.controller';
import { computeDays, audit, parseDateOnly, dateKey, countLeaveDays, todayIn, userTimezone } from '../../../utils/attendanceRegister';
import { approverAccess, teamUserIds, reportingManager, orgWideApprovers } from '../../../utils/reportingLine';
import { attendanceAlertRecipients, localClock } from '../../../utils/attendanceAlerts';

const NOT_MIGRATED = 'Attendance requests are not set up on this database yet — run the latest migration.';
const DAY = 86_400_000;
const MAX_PAST_DAYS = 60;
const MAX_FUTURE_DAYS = 60;
const LABEL: Record<string, string> = { MISSED_PUNCH: 'missed punch', WFH: 'work from home', ON_DUTY: 'on duty', COMP_OFF: 'comp-off', EARLY_CHECKOUT: 'early check-out' };

function guard(fn: (req: AuthRequest, res: Response) => Promise<unknown>) {
  return (req: AuthRequest, res: Response, next: NextFunction) =>
    fn(req, res).catch(err => next(isMissingTable(err) ? new AppError(503, NOT_MIGRATED) : err));
}

const include = {
  user: { select: { id: true, name: true, avatarUrl: true } },
  decider: { select: { id: true, name: true } },
};

const CreateSchema = z.object({
  type: z.enum(['MISSED_PUNCH', 'WFH', 'ON_DUTY', 'COMP_OFF', 'EARLY_CHECKOUT']),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  checkInAt: z.string().datetime().nullable().optional(),
  checkOutAt: z.string().datetime().nullable().optional(),
  reason: z.string().trim().min(3, 'Say briefly why').max(500),
});

/** POST /hr/attendance/requests */
export const createRequest = guard(async (req, res) => {
  const orgId = req.user!.orgId;
  const userId = req.user!.id;
  const data = CreateSchema.parse(req.body);
  const date = parseDateOnly(data.date);
  const today = todayIn(await userTimezone(orgId, userId));
  const ageDays = Math.round((today.getTime() - date.getTime()) / DAY);

  if (ageDays > MAX_PAST_DAYS) throw new AppError(400, `Requests can go back at most ${MAX_PAST_DAYS} days`);
  if ((data.type === 'MISSED_PUNCH' || data.type === 'COMP_OFF') && ageDays < 0) throw new AppError(400, `A ${LABEL[data.type]} request can't be for a future date`);
  if (ageDays < -MAX_FUTURE_DAYS) throw new AppError(400, `Requests can be at most ${MAX_FUTURE_DAYS} days ahead`);

  let checkInAt: Date | null = null, checkOutAt: Date | null = null;
  if (data.type === 'MISSED_PUNCH') {
    checkInAt = data.checkInAt ? new Date(data.checkInAt) : null;
    checkOutAt = data.checkOutAt ? new Date(data.checkOutAt) : null;
    if (!checkInAt && !checkOutAt) throw new AppError(400, 'Give the check-in time, the check-out time, or both');
    const lo = date.getTime() - 12 * 3_600_000, hi = date.getTime() + 36 * 3_600_000; // allows night shifts
    for (const t of [checkInAt, checkOutAt]) {
      if (t && (t.getTime() < lo || t.getTime() > hi)) throw new AppError(400, 'The times must be on the day you picked');
      if (t && t.getTime() > Date.now()) throw new AppError(400, "Times can't be in the future");
    }
    if (checkInAt && checkOutAt && checkOutAt <= checkInAt) throw new AppError(400, 'Check-out must be after check-in');
    if (!checkInAt) {
      // Only a check-out: there must be an open session that day to close.
      const open = await prisma.attendanceRecord.findFirst({ where: { orgId, userId, date, checkInAt: { not: null }, checkOutAt: null } });
      if (!open) throw new AppError(400, "There's no open session that day to add a check-out to — give the check-in time too");
      if (checkOutAt! <= open.checkInAt!) throw new AppError(400, 'Check-out must be after that day’s check-in');
    }
    if (checkInAt && !checkOutAt) throw new AppError(400, 'Give the check-out time too, so the session has an end');
  } else if (data.type === 'COMP_OFF') {
    // Earned by working on a day off: it must be a weekly off / holiday, with real worked time.
    const { days } = await countLeaveDays(orgId, userId, date, date, false);
    if (days !== 0) throw new AppError(400, 'Comp-off is only for work on a weekly off or holiday — that date is a working day');
    if (!(await compOffType(orgId))) throw new AppError(400, "Comp-off isn't set up — HR needs to mark a leave type as comp-off in Leave settings");
    const { minutes, policy } = await workedOn(orgId, userId, date);
    if (minutes < policy.minHalfDayMinutes) throw new AppError(400, `You need at least ${Math.round(policy.minHalfDayMinutes / 60 * 10) / 10} hours recorded that day (found ${Math.round(minutes / 6) / 10}h) — raise a missed punch first if a session is missing`);
  } else {
    const { days } = await countLeaveDays(orgId, userId, date, date, false);
    if (days === 0) throw new AppError(400, "That's a weekly off or holiday — no request is needed");
    if (data.type === 'EARLY_CHECKOUT') {
      // Asked in advance: today or a later day, with the time they plan to leave.
      if (ageDays > 0) throw new AppError(400, 'Early check-out permission is asked in advance — pick today or a later date');
      checkOutAt = data.checkOutAt ? new Date(data.checkOutAt) : null;
      if (!checkOutAt) throw new AppError(400, 'Give the time you plan to leave');
      const lo = date.getTime() - 12 * 3_600_000, hi = date.getTime() + 36 * 3_600_000;
      if (checkOutAt.getTime() < lo || checkOutAt.getTime() > hi) throw new AppError(400, 'The leaving time must be on the day you picked');
      if (checkOutAt.getTime() < Date.now() - 15 * 60_000) throw new AppError(400, 'That time has already passed — give the time you plan to leave');
    }
  }

  const leave = await prisma.leaveRequest.findFirst({
    where: { orgId, userId, status: { in: ['PENDING', 'APPROVED'] }, halfDay: false, startDate: { lte: date }, endDate: { gte: date } },
  });
  if (leave) throw new AppError(400, 'You have full-day leave on that date — cancel it first');
  const dup = await prisma.attendanceRequest.findFirst({ where: { orgId, userId, date, type: data.type, status: { in: ['PENDING', 'APPROVED'] } } });
  if (dup) throw new AppError(400, `You already have a ${LABEL[data.type]} request for that date`);
  if (data.type === 'WFH' || data.type === 'ON_DUTY') {
    const other = await prisma.attendanceRequest.findFirst({ where: { orgId, userId, date, type: { in: ['WFH', 'ON_DUTY'] }, status: { in: ['PENDING', 'APPROVED'] } } });
    if (other) throw new AppError(400, `You already have a ${LABEL[other.type]} request for that date`);
  }

  const request = await prisma.attendanceRequest.create({
    data: { orgId, userId, type: data.type, date, checkInAt, checkOutAt, reason: data.reason },
    include,
  });
  logAction(userId, 'CREATE', 'AttendanceRequest', request.id, { type: data.type, date: data.date });
  sseManager.broadcastAll(orgId, SSEEvent.ATTENDANCE_UPDATED, { userId, type: 'request' });

  const manager = await reportingManager(orgId, userId);
  let to = manager ? [{ id: manager.userId }] : await orgWideApprovers(orgId, 'hr.attendance.update');
  let title = `${request.user.name} asked for ${LABEL[data.type]} on ${data.date}`;
  if (data.type === 'EARLY_CHECKOUT') {
    // Goes to the reporting manager, team lead(s) and HR together — any of them can approve.
    const seen = new Set<string>();
    to = [...to, ...(await attendanceAlertRecipients(orgId, userId)).map(r => ({ id: r.userId }))].filter(m => !seen.has(m.id) && !!seen.add(m.id));
    title = `${request.user.name} asks to leave early at ${localClock(checkOutAt!, await userTimezone(orgId, userId))} on ${data.date}`;
  }
  for (const m of to) {
    if (m.id === userId) continue;
    createNotification({
      orgId, userId: m.id, type: 'ATTENDANCE_REQUEST',
      title,
      body: `${data.reason.slice(0, 140)} — open Attendance → Approvals.`,
      entityType: 'ATTENDANCE_REQUEST', entityId: request.id,
    }).catch(() => {});
  }
  res.status(201).json({ ...request, approver: manager ? { id: manager.userId, name: manager.name } : null });
});

/** GET /hr/attendance/requests?scope=mine|team|org&status= */
export const listRequests = guard(async (req, res) => {
  const orgId = req.user!.orgId;
  const { scope, status, userId } = req.query as Record<string, string>;
  const team = await teamUserIds(req);
  const orgWideDecide = await isOrgWide(req, 'hr.attendance.update');
  const where: any = { orgId };
  if (scope === 'org') {
    if (!(await isOrgWide(req, 'hr.attendance.read'))) throw new AppError(403, "Only HR and admins can see everyone's requests");
    if (userId) where.userId = userId;
  } else if (scope === 'team') {
    where.userId = userId ? (team.includes(userId) ? userId : '__none__') : { in: team };
  } else {
    where.userId = req.user!.id;
  }
  if (status) where.status = status;
  const rows = await prisma.attendanceRequest.findMany({ where, include, orderBy: [{ status: 'asc' }, { date: 'desc' }], take: 500 });
  const teamSet = new Set(team);
  res.json(rows.map(r => ({
    ...r,
    date: dateKey(r.date),
    canDecide: r.status === 'PENDING' && r.userId !== req.user!.id && (orgWideDecide || teamSet.has(r.userId)),
  })));
});

/** POST /hr/attendance/requests/:id/cancel — the requester withdraws a pending request */
export const cancelRequest = guard(async (req, res) => {
  const orgId = req.user!.orgId;
  const r = await prisma.attendanceRequest.findFirst({ where: { id: req.params.id, orgId, userId: req.user!.id } });
  if (!r) throw new AppError(404, 'Request not found');
  if (r.status !== 'PENDING') throw new AppError(400, `This request is already ${r.status.toLowerCase()}`);
  const updated = await prisma.attendanceRequest.update({ where: { id: r.id }, data: { status: 'CANCELLED' }, include });
  sseManager.broadcastAll(orgId, SSEEvent.ATTENDANCE_UPDATED, { userId: r.userId, type: 'request' });
  res.json({ ...updated, date: dateKey(updated.date) });
});

const DecideSchema = z.object({
  approve: z.boolean(),
  note: z.string().trim().max(500).optional(),
});

/** POST /hr/attendance/requests/:id/decide { approve, note } */
export const decideRequest = guard(async (req, res) => {
  const orgId = req.user!.orgId;
  const { approve, note } = DecideSchema.parse(req.body);
  const r = await prisma.attendanceRequest.findFirst({ where: { id: req.params.id, orgId }, include });
  if (!r) throw new AppError(404, 'Request not found');
  if (r.status !== 'PENDING') throw new AppError(400, `This request is already ${r.status.toLowerCase()}`);
  const access = await approverAccess(req, r.userId, 'hr.attendance.update');
  if (access.self) throw new AppError(403, "You can't decide your own request");
  if (!access.canDecide) throw new AppError(403, "Only this person's manager (or someone above them), HR or an admin can decide this request");
  if (!approve && !note) throw new AppError(400, 'Give a reason for rejecting');

  // Claim it first so two approvers can't both act on the same request.
  const claimed = await prisma.attendanceRequest.updateMany({
    where: { id: r.id, status: 'PENDING' },
    data: { status: approve ? 'APPROVED' : 'REJECTED', decidedById: req.user!.id, decidedAt: new Date(), decisionNote: note ?? null },
  });
  if (claimed.count === 0) throw new AppError(409, 'Someone else has just decided this request');

  let recordId: string | null = null;
  let credit: number | null = null;
  if (approve && r.type === 'COMP_OFF') {
    try {
      credit = await creditCompOff(orgId, req.user!.id, r);
    } catch (err) {
      await prisma.attendanceRequest.update({ where: { id: r.id }, data: { status: 'PENDING', decidedById: null, decidedAt: null, decisionNote: null } });
      throw err;
    }
  }
  if (approve && r.type === 'MISSED_PUNCH') {
    try {
      recordId = await applyMissedPunch(orgId, req.user!.id, r);
    } catch (err) {
      // Undo the claim so the request can be decided again once fixed.
      await prisma.attendanceRequest.update({ where: { id: r.id }, data: { status: 'PENDING', decidedById: null, decidedAt: null, decisionNote: null } });
      throw err;
    }
  }
  const updated = await prisma.attendanceRequest.update({ where: { id: r.id }, data: { recordId }, include });

  if (approve) {
    await audit(orgId, req.user!.id, {
      userId: r.userId, date: r.date, entityType: 'ATTENDANCE_REQUEST', entityId: r.id, action: 'REQUEST_APPROVED',
      after: { type: r.type, checkInAt: r.checkInAt, checkOutAt: r.checkOutAt, recordId }, reason: note ?? r.reason,
    });
    await computeDays(orgId, r.userId, r.date, r.date);
  }
  logAction(req.user!.id, 'UPDATE', 'AttendanceRequest', r.id, { approve, type: r.type });
  sseManager.broadcastAll(orgId, SSEEvent.ATTENDANCE_UPDATED, { userId: r.userId, type: 'request' });
  createNotification({
    orgId, userId: r.userId, type: 'ATTENDANCE_REQUEST',
    title: `Your ${LABEL[r.type]} request for ${dateKey(r.date)} was ${approve ? 'approved' : 'rejected'}${credit ? ` — ${credit} day${credit === 1 ? '' : 's'} added to your leave` : ''}`,
    body: note ? `${req.user!.email}: ${note}` : undefined,
    entityType: 'ATTENDANCE_REQUEST', entityId: r.id,
  }).catch(() => {});
  res.json({ ...updated, date: dateKey(updated.date), credit });
});

const compOffType = (orgId: string) => prisma.leaveType.findFirst({ where: { orgId, isActive: true, isCompOff: true }, orderBy: { createdAt: 'asc' } });

/** Minutes recorded on a date (computed, not saved) and the person's policy. */
async function workedOn(orgId: string, userId: string, date: Date) {
  const { days, policy } = await computeDays(orgId, userId, date, date, { persist: false });
  return { minutes: Number(days[0]?.workedMinutes ?? 0), policy };
}

/** Approved comp-off: 1 day for a full day's work, 0.5 for at least a half day; lapses after the type's expiry. */
async function creditCompOff(orgId: string, deciderId: string, r: { id: string; userId: string; date: Date }) {
  const type = await compOffType(orgId);
  if (!type) throw new AppError(400, "Comp-off isn't set up — mark a leave type as comp-off in Leave settings");
  const { minutes, policy } = await workedOn(orgId, r.userId, r.date);
  const credit = minutes >= policy.minFullDayMinutes ? 1 : minutes >= policy.minHalfDayMinutes ? 0.5 : 0;
  if (!credit) throw new AppError(409, 'Not enough time is recorded that day any more to earn comp-off');
  const dup = await prisma.leaveBalanceAdjustment.findFirst({ where: { orgId, kind: 'COMP_OFF', sourceId: r.id } });
  if (dup) return Number(dup.days);
  const expiresOn = type.compOffExpiryDays > 0 ? new Date(r.date.getTime() + type.compOffExpiryDays * DAY) : null;
  const row = await prisma.leaveBalanceAdjustment.create({
    data: { orgId, userId: r.userId, leaveTypeId: type.id, year: r.date.getUTCFullYear(), days: credit, kind: 'COMP_OFF', expiresOn, sourceId: r.id, reason: `Worked on ${dateKey(r.date)} (${Math.round(minutes / 6) / 10}h)`, createdBy: deciderId },
  });
  await audit(orgId, deciderId, { userId: r.userId, date: r.date, entityType: 'LEAVE_BALANCE', entityId: row.id, action: 'COMP_OFF_CREDIT', after: { leaveType: type.name, days: credit, expiresOn: expiresOn ? dateKey(expiresOn) : null }, reason: `Comp-off request ${r.id}` });
  return credit;
}

/** Creates the missing session, or closes the open one. Returns the record id. */
async function applyMissedPunch(orgId: string, deciderId: string, r: { id: string; userId: string; date: Date; checkInAt: Date | null; checkOutAt: Date | null; reason: string }) {
  const sessions = await prisma.attendanceRecord.findMany({ where: { orgId, userId: r.userId, date: r.date }, orderBy: { checkInAt: 'asc' } });
  const why = `Missed punch request ${r.id}: ${r.reason}`;

  if (!r.checkInAt) {
    const open = sessions.find(s => s.checkInAt && !s.checkOutAt);
    if (!open) throw new AppError(409, 'That day no longer has an open session to close — ask them to raise a new request with both times');
    if (r.checkOutAt! <= open.checkInAt!) throw new AppError(409, 'The check-out is before that session’s check-in');
    const saved = await prisma.attendanceRecord.update({ where: { id: open.id }, data: { checkOutAt: r.checkOutAt } });
    await audit(orgId, deciderId, { userId: r.userId, date: r.date, entityType: 'ATTENDANCE_RECORD', entityId: saved.id, action: 'TIME_EDIT', before: { checkInAt: open.checkInAt, checkOutAt: null }, after: { checkInAt: saved.checkInAt, checkOutAt: saved.checkOutAt }, reason: why });
    return saved.id;
  }

  const inT = r.checkInAt.getTime(), outT = r.checkOutAt!.getTime();
  const clash = sessions.find(s => {
    const a = s.checkInAt?.getTime() ?? 0;
    const b = s.checkOutAt?.getTime() ?? Number.POSITIVE_INFINITY;
    return a < outT && b > inT;
  });
  if (clash) throw new AppError(409, 'Those times overlap a session already recorded that day');
  const saved = await prisma.attendanceRecord.create({
    data: { orgId, userId: r.userId, date: r.date, source: 'MANUAL', checkInAt: r.checkInAt, checkOutAt: r.checkOutAt, notes: `Approved missed punch` },
  });
  await audit(orgId, deciderId, { userId: r.userId, date: r.date, entityType: 'ATTENDANCE_RECORD', entityId: saved.id, action: 'REGULARISE', before: null, after: { checkInAt: saved.checkInAt, checkOutAt: saved.checkOutAt }, reason: why });
  return saved.id;
}
