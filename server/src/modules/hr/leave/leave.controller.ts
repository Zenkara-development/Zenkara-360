import { Response, NextFunction } from 'express';
import { z } from 'zod';
import { prisma } from '../../../utils/prisma';
import { isOrgWide, assertNotOwnRecord } from '../../../middleware/requireAccess';
import { AuthRequest } from '../../../middleware/authenticate';
import { AppError } from '../../../middleware/errorHandler';
import { runWorkflows } from '../../../utils/workflow-engine';
import { sendMail, emailTemplates } from '../../../utils/mailer';
import { sseManager, SSEEvent } from '../../../utils/sse';
import { createNotification } from '../../notifications/notifications.controller';
import { logAction } from '../../../utils/auditLog';

const fmt = (d: Date) => d.toISOString().slice(0, 10);

// ─── Leave Types ─────────────────────────────────────────────────────────────

const LeaveTypeSchema = z.object({
  name: z.string().min(1),
  annualQuota: z.number().int().min(0).max(365).default(12),
  isPaid: z.boolean().default(true),
  color: z.string().optional(),
  isActive: z.boolean().optional(),
  carryForward: z.boolean().optional(),
  carryForwardMaxDays: z.number().int().min(0).max(365).optional(),
  carryForwardExpiryMonths: z.number().int().min(0).max(12).optional(),
  allowHalfDay: z.boolean().optional(),
  isUnlimited: z.boolean().optional(),
  minNoticeDays: z.number().int().min(0).max(365).optional(),
  maxConsecutiveDays: z.number().int().min(0).max(365).optional(),
  allowBackdated: z.boolean().optional(),
  backdatedMaxDays: z.number().int().min(0).max(365).optional(),
  documentRequiredAfterDays: z.number().int().min(0).max(365).optional(),
  sandwichRule: z.boolean().optional(),
  accrual: z.enum(['ANNUAL', 'MONTHLY']).optional(),
  prorateFirstYear: z.boolean().optional(),
  allowedDuringProbation: z.boolean().optional(),
  approvalFlow: z.enum(['MANAGER', 'MANAGER_HR', 'TWO_LEVEL']).optional(),
  isCompOff: z.boolean().optional(),
  compOffExpiryDays: z.number().int().min(0).max(730).optional(),
  encashable: z.boolean().optional(),
});
import { audit, parseDateOnly as parseD, computeDays, countLeaveDays } from '../../../utils/attendanceRegister';
import { approverAccess, teamUserIds, reportingManager, orgWideApprovers, leaveApproverOptions } from '../../../utils/reportingLine';
import { getPermCtx } from '../../../utils/permissions';
import * as storage from '../../../utils/storage';
import { assertUploadAllowed, sanitiseFilename } from '../../../utils/uploadPolicy';
import {
  computeBalances, assertBalance, assertLeaveRules, documentMissing, recordQuotaChange,
  canDecideLeave, managerUserIds, FLOW_LEVELS, levelLabel,
} from '../../../utils/leavePolicy';
export { computeBalances };


export async function listLeaveTypes(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const activeOnly = req.query.all !== '1';
    const types = await prisma.leaveType.findMany({
      where: { orgId: req.user!.orgId, ...(activeOnly ? { isActive: true } : {}) },
      orderBy: { name: 'asc' },
    });
    res.json(types);
  } catch (err) { next(err); }
}

export async function createLeaveType(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const data = LeaveTypeSchema.parse(req.body);
    const type = await prisma.leaveType.create({ data: { ...data, orgId: req.user!.orgId } });
    res.status(201).json(type);
  } catch (err) { next(err); }
}

export async function updateLeaveType(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const data = LeaveTypeSchema.partial().parse(req.body);
    const existing = await prisma.leaveType.findFirst({ where: { id: req.params.id, orgId: req.user!.orgId } });
    if (!existing) throw new AppError(404, 'Leave type not found');
    // Keep earlier years on the quota they had (otherwise a change rewrites past balances).
    if (data.annualQuota !== undefined) await recordQuotaChange(req.user!.orgId, existing, data.annualQuota);
    const type = await prisma.leaveType.update({ where: { id: req.params.id }, data });
    res.json(type);
  } catch (err) { next(err); }
}

export async function deleteLeaveType(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    // Soft-delete (isActive: false) rather than a hard delete — existing
    // LeaveRequests reference this row (RESTRICT on delete), and keeping
    // history intact matters more here than freeing up the name.
    const existing = await prisma.leaveType.findFirst({ where: { id: req.params.id, orgId: req.user!.orgId } });
    if (!existing) throw new AppError(404, 'Leave type not found');
    await prisma.leaveType.update({ where: { id: req.params.id }, data: { isActive: false } });
    res.json({ message: 'Leave type deactivated' });
  } catch (err) { next(err); }
}

// ─── Balance ──────────────────────────────────────────────────────────────────

/**
 * Balance per leave type for a user in a year:
 *   opening (carry-forward from last year, capped, lapsing after N months) + quota + adjustments − used (approved, incl. half days)
 */
/** GET /hr/leave/balance[?userId=&year=] — own balances; managers may query anyone */
export async function myBalance(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const asked = typeof req.query.userId === 'string' && req.query.userId !== req.user!.id ? req.query.userId : null;
    let userId = req.user!.id;
    if (asked) {
      // HR sees anyone; a manager sees the people they approve leave for.
      if (!(await isOrgWide(req, 'hr.leave.read')) && !(await teamUserIds(req)).includes(asked)) {
        throw new AppError(403, "You can only see the balances of people in your team");
      }
      userId = asked;
    }
    const year = Number(req.query.year) || new Date().getUTCFullYear();
    res.json(await computeBalances(req.user!.orgId, userId, year));
  } catch (err) { next(err); }
}

const AdjustSchema = z.object({ userId: z.string(), leaveTypeId: z.string(), year: z.number().int().min(2000).max(2100), days: z.number().min(-365).max(365), reason: z.string().min(1) });

/** POST /hr/leave/balances/adjust — managers credit/debit a balance (opening balance, comp-off, correction). Audited. */
export async function adjustBalance(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const data = AdjustSchema.parse(req.body);
    assertNotOwnRecord(req, data.userId, 'adjust a leave balance');
    const [user, type] = await Promise.all([prisma.user.findFirst({ where: { id: data.userId, orgId } }), prisma.leaveType.findFirst({ where: { id: data.leaveTypeId, orgId } })]);
    if (!user || !type) throw new AppError(404, 'User or leave type not found');
    const row = await prisma.leaveBalanceAdjustment.create({ data: { orgId, userId: data.userId, leaveTypeId: data.leaveTypeId, year: data.year, days: data.days, reason: data.reason, createdBy: req.user!.id } });
    await audit(orgId, req.user!.id, { userId: data.userId, entityType: 'LEAVE_BALANCE', entityId: row.id, action: 'BALANCE_ADJUST', after: { leaveType: type.name, year: data.year, days: data.days }, reason: data.reason });
    res.status(201).json(row);
  } catch (err) { next(err); }
}

// ─── Requests ────────────────────────────────────────────────────────────────

const RequestSchema = z.object({
  leaveTypeId: z.string(),
  startDate: z.string(), // YYYY-MM-DD
  endDate: z.string(),
  reason: z.string().optional(),
  halfDay: z.boolean().optional(),
  halfDayPeriod: z.enum(['AM', 'PM']).optional(),
  /** Who the employee sends the request to (one of GET /hr/leave/approvers). Empty = reporting manager. */
  sendToId: z.string().optional(),
});

/** Days the leave takes: working days only, plus sandwiched offs when the type says so; split by year. */
async function leaveDays(orgId: string, userId: string, type: { sandwichRule: boolean }, startDate: Date, endDate: Date, halfDay: boolean) {
  const { days, byYear } = await countLeaveDays(orgId, userId, startDate, endDate, halfDay, { sandwich: type.sandwichRule });
  if (days <= 0) throw new AppError(400, halfDay
    ? "That day is a weekly off or holiday — there's nothing to take leave from"
    : 'Those dates are all weekly offs or holidays — no leave is needed');
  return { days, byYear };
}

/**
 * Pending or approved leave that clashes with these dates. A morning half day
 * and an afternoon half day on the same date don't clash.
 */
async function findOverlap(orgId: string, userId: string, startDate: Date, endDate: Date, halfDay: boolean, halfDayPeriod: string | null | undefined, excludeId?: string) {
  const rows = await prisma.leaveRequest.findMany({
    where: { orgId, userId, status: { in: ['PENDING', 'APPROVED'] }, startDate: { lte: endDate }, endDate: { gte: startDate }, ...(excludeId ? { id: { not: excludeId } } : {}) },
    select: { id: true, halfDay: true, halfDayPeriod: true, startDate: true },
  });
  const mine = halfDay ? (halfDayPeriod ?? 'AM') : null;
  return rows.find(r => !(halfDay && r.halfDay && r.startDate.getTime() === startDate.getTime() && (r.halfDayPeriod ?? 'AM') !== mine)) ?? null;
}

/**
 * Approved leave wins over an earlier manual "Absent" / "LOP" mark by HR on
 * the same days. Without this the manual row was kept, the day stayed
 * Absent and payroll deducted LOP for approved paid leave.
 */
async function clearManualAbsences(orgId: string, actorId: string, userId: string, startDate: Date, endDate: Date, requestId: string) {
  const rows = await prisma.attendanceDay.findMany({
    where: { orgId, userId, source: 'MANUAL', date: { gte: startDate, lte: endDate }, status: { in: ['ABSENT', 'LOP', 'UNPAID_LEAVE'] } },
    select: { id: true, date: true, status: true },
  });
  if (!rows.length) return;
  await prisma.attendanceDay.deleteMany({ where: { id: { in: rows.map(r => r.id) } } });
  for (const r of rows) {
    await audit(orgId, actorId, { userId, date: r.date, entityType: 'ATTENDANCE_DAY', entityId: r.id, action: 'MANUAL_CLEARED_BY_LEAVE', before: { status: r.status, source: 'MANUAL' }, after: { requestId }, reason: 'Approved leave replaces the manual mark' });
  }
}

/** After leave is approved or changed: clear manual absences, then recompute the days. */
async function syncApprovedLeave(orgId: string, actorId: string, userId: string, startDate: Date, endDate: Date, requestId: string, recomputeFrom = startDate, recomputeTo = endDate) {
  await clearManualAbsences(orgId, actorId, userId, startDate, endDate, requestId);
  await computeDays(orgId, userId, recomputeFrom, recomputeTo);
}

const include = {
  leaveType: true,
  user: { select: { id: true, name: true, avatarUrl: true } },
  decider: { select: { id: true, name: true } },
  approvals: { orderBy: { level: 'asc' as const } },
};

/** Tell whoever approves this person's leave: the person they chose, else their manager, else the org-wide approvers. */
async function notifyApprovers(orgId: string, request: { id: string; userId: string; user: { name: string } }, leaveTypeName: string, startDate: Date, endDate: Date, days: number, sentTo?: { id: string; name: string; email: string } | null) {
  const manager = sentTo ? { userId: sentTo.id, name: sentTo.name, email: sentTo.email } : await reportingManager(orgId, request.userId);
  const to = manager ? [{ id: manager.userId, name: manager.name, email: manager.email }] : await orgWideApprovers(orgId, 'hr.leave.update');
  for (const m of to) {
    if (m.id === request.userId) continue;
    await createNotification({
      orgId, userId: m.id, type: 'LEAVE_REQUESTED',
      title: `${request.user.name} requested ${leaveTypeName}`,
      body: `${fmt(startDate)} → ${fmt(endDate)} (${days} day${days === 1 ? '' : 's'}). Open Leave → Approvals.`,
      entityType: 'LEAVE_REQUEST', entityId: request.id,
    }).catch(() => {});
    sendMail({ ...emailTemplates.leaveRequested(m.email, m.name, request.user.name, leaveTypeName, fmt(startDate), fmt(endDate), days), orgId }).catch(() => {});
  }
  return manager;
}

function parseDateOnly(s: string): Date {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export async function createRequest(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const data = RequestSchema.parse(req.body);
    const orgId = req.user!.orgId;
    const userId = req.user!.id;

    const leaveType = await prisma.leaveType.findFirst({ where: { id: data.leaveTypeId, orgId, isActive: true } });
    if (!leaveType) throw new AppError(404, 'Leave type not found');

    const startDate = parseDateOnly(data.startDate);
    const endDate = data.halfDay ? startDate : parseDateOnly(data.endDate);
    if (endDate < startDate) throw new AppError(400, 'End date must be on or after the start date');
    if (data.halfDay && !leaveType.allowHalfDay) throw new AppError(400, `${leaveType.name} cannot be taken as a half day`);
    if (await findOverlap(orgId, userId, startDate, endDate, !!data.halfDay, data.halfDayPeriod)) throw new AppError(400, 'You already have leave on those dates');
    const { days, byYear } = await leaveDays(orgId, userId, leaveType, startDate, endDate, !!data.halfDay);
    await assertLeaveRules(orgId, userId, leaveType, startDate, days, false);
    await assertBalance(orgId, userId, leaveType, byYear, { countPending: true });

    let sentTo: { id: string; name: string; email: string } | null = null;
    if (data.sendToId) {
      const options = await leaveApproverOptions(orgId, userId);
      const pick = options.find(o => o.userId === data.sendToId);
      if (!pick) throw new AppError(400, "You can't send your leave request to that person — pick your manager, team lead, department head or HR");
      const u = await prisma.user.findUnique({ where: { id: pick.userId }, select: { email: true } });
      sentTo = { id: pick.userId, name: pick.name, email: u?.email ?? '' };
    }

    const request = await prisma.leaveRequest.create({
      data: { orgId, userId, leaveTypeId: data.leaveTypeId, startDate, endDate, days, halfDay: !!data.halfDay, halfDayPeriod: data.halfDay ? (data.halfDayPeriod ?? 'AM') : null, reason: data.reason, sentToId: sentTo?.id ?? null },
      include,
    });

    logAction(userId, 'CREATE', 'LeaveRequest', request.id, { leaveType: leaveType.name, days });
    sseManager.broadcastAll(orgId, SSEEvent.LEAVE_UPDATED, { id: request.id, userId, type: 'created' });
    // Goes up the reporting line: the person's manager decides (HR / Admin can too).
    const manager = await notifyApprovers(orgId, request, leaveType.name, startDate, endDate, days, sentTo);

    /* Automation hook — e.g. "when anyone requests more than 5 days,
       notify HR ops" (condition: days gt 5) or webhook a payroll system. */
    runWorkflows({
      trigger: 'LEAVE_REQUESTED', orgId, entityType: 'LEAVE', entityId: request.id,
      entity: { ...(request as any), leaveType: leaveType.name, employeeName: (request as any).user?.name },
    }).catch(() => {});

    const docNeeded = leaveType.documentRequiredAfterDays > 0 && days > leaveType.documentRequiredAfterDays;
    res.status(201).json({ ...request, approver: manager ? { id: manager.userId, name: manager.name } : null, documentRequired: docNeeded });
  } catch (err) { next(err); }
}

/**
 * GET /hr/leave/requests?scope=mine|team|org&status=&userId=
 *   mine (default) — your own requests
 *   team — everyone below you in the reporting chain
 *   org  — everyone (org-wide approvers only)
 * Each row says whether the caller may decide it (canDecide).
 */
export async function listRequests(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const { status, userId, scope } = req.query as Record<string, string>;
    const orgWideRead = await isOrgWide(req, 'hr.leave.read');
    const orgWideDecide = await isOrgWide(req, 'hr.leave.update');
    const team = await teamUserIds(req);

    const where: any = { orgId };
    if (scope === 'org') {
      if (!orgWideRead) throw new AppError(403, "Only HR and admins can see everyone's leave");
      if (userId) where.userId = userId;
    } else if (scope === 'team') {
      // Below you in the reporting line, plus anything sent to you by name.
      const inTeam = userId ? (team.includes(userId) ? userId : '__none__') : { in: team };
      where.OR = [{ userId: inTeam }, { sentToId: req.user!.id, ...(userId ? { userId } : {}) }];
    } else {
      where.userId = req.user!.id;
    }
    if (status) where.status = status;

    const requests = await prisma.leaveRequest.findMany({ where, include, orderBy: { createdAt: 'desc' }, take: 500 });
    const teamSet = new Set(team);
    const mgr = await managerUserIds(orgId, [...new Set(requests.filter(r => r.approvalLevel > 1).map(r => r.userId))]);
    const docs = await prisma.attachment.groupBy({ by: ['entityId'], where: { entityType: 'LEAVE_REQUEST', entityId: { in: requests.map(r => r.id) } }, _count: { _all: true } });
    const docCount = new Map(docs.map(d => [d.entityId, d._count._all]));
    const deciderIds = [...new Set([...requests.flatMap(r => r.approvals.map(a => a.approverId)), ...requests.flatMap(r => r.sentToId ? [r.sentToId] : [])])];
    const names = new Map((await prisma.user.findMany({ where: { id: { in: deciderIds } }, select: { id: true, name: true } })).map(u => [u.id, u.name]));
    res.json(requests.map(r => {
      const flow = r.leaveType.approvalFlow;
      const steps = FLOW_LEVELS[flow] ?? 1;
      const days = Number(r.days);
      return {
        ...r,
        approvals: r.approvals.map(a => ({ ...a, approverName: names.get(a.approverId) ?? null, label: levelLabel(flow, a.level) })),
        approvalSteps: steps,
        waitingOn: r.status === 'PENDING' ? levelLabel(flow, r.approvalLevel) : null,
        sentTo: r.sentToId ? { id: r.sentToId, name: names.get(r.sentToId) ?? null } : null,
        documents: docCount.get(r.id) ?? 0,
        documentRequired: r.leaveType.documentRequiredAfterDays > 0 && days > r.leaveType.documentRequiredAfterDays,
        canDecide: r.status === 'PENDING' && canDecideLeave({
          callerId: req.user!.id, requesterId: r.userId, flow, level: r.approvalLevel,
          reportUserIds: team, orgWide: orgWideDecide, managerUserId: mgr.get(r.userId) ?? null,
          approvedBy: r.approvals.filter(a => a.decision === 'APPROVED').map(a => a.approverId),
          sentToId: r.sentToId,
        }),
        canDecideCancel: r.status === 'APPROVED' && r.cancelRequestStatus === 'PENDING' && r.userId !== req.user!.id && (orgWideDecide || teamSet.has(r.userId) || r.sentToId === req.user!.id),
      };
    }));
  } catch (err) { next(err); }
}

export async function cancelRequest(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const request = await prisma.leaveRequest.findFirst({ where: { id: req.params.id, orgId: req.user!.orgId } });
    if (!request) throw new AppError(404, 'Leave request not found');
    if (request.userId !== req.user!.id) throw new AppError(403, 'You can only cancel your own request');
    if (request.status !== 'PENDING') throw new AppError(400, 'Only a pending request can be cancelled');

    const updated = await prisma.leaveRequest.update({ where: { id: request.id }, data: { status: 'CANCELLED' }, include });
    logAction(req.user!.id, 'UPDATE', 'LeaveRequest', request.id, { action: 'cancelled' });
    res.json(updated);
  } catch (err) { next(err); }
}

const RejectSchema = z.object({ reason: z.string().min(1) });

async function decide(req: AuthRequest, res: Response, next: NextFunction, approve: boolean) {
  try {
    const orgId = req.user!.orgId;
    const request = await prisma.leaveRequest.findFirst({ where: { id: req.params.id, orgId }, include });
    if (!request) throw new AppError(404, 'Leave request not found');
    if (request.status !== 'PENDING') throw new AppError(400, `This request is already ${request.status.toLowerCase()}`);
    if (request.userId === req.user!.id) throw new AppError(403, "You can't approve or reject your own leave");
    const flow = request.leaveType.approvalFlow;
    const level = request.approvalLevel;
    const steps = FLOW_LEVELS[flow] ?? 1;
    const [ctx, orgWide, mgr] = await Promise.all([getPermCtx(req.user!), isOrgWide(req, 'hr.leave.update'), managerUserIds(orgId, [request.userId])]);
    const approvedBy = request.approvals.filter(a => a.decision === 'APPROVED').map(a => a.approverId);
    if (approvedBy.includes(req.user!.id)) throw new AppError(403, 'You already approved an earlier step — someone else has to approve this one');
    if (!canDecideLeave({ callerId: req.user!.id, requesterId: request.userId, flow, level, reportUserIds: ctx.reportUserIds, orgWide, managerUserId: mgr.get(request.userId) ?? null, approvedBy, sentToId: request.sentToId })) {
      throw new AppError(403, level <= 1
        ? "Only the person this was sent to, this person's manager (or someone above them), HR or an admin can decide this request"
        : `This request is waiting for ${levelLabel(flow, level)} approval`);
    }

    let rejectionReason: string | undefined;
    if (!approve) {
      rejectionReason = RejectSchema.parse(req.body).reason;
    }

    if (approve) {
      if (await documentMissing(request.leaveType, request.id, Number(request.days))) {
        throw new AppError(400, `${request.leaveType.name} longer than ${request.leaveType.documentRequiredAfterDays} day${request.leaveType.documentRequiredAfterDays === 1 ? '' : 's'} needs a supporting document before it can be approved — ask them to attach one`);
      }
      const { byYear } = await countLeaveDays(orgId, request.userId, request.startDate, request.endDate, request.halfDay, { sandwich: request.leaveType.sandwichRule });
      await assertBalance(orgId, request.userId, request.leaveType, byYear, { countPending: false });
    }

    // HR / admin approving settles the whole chain; otherwise each step needs its own approver.
    const final = !approve || level >= steps || orgWide;
    if (approve && !final) {
      const moved = await prisma.leaveRequest.updateMany({ where: { id: request.id, status: 'PENDING', approvalLevel: level }, data: { approvalLevel: level + 1 } });
      if (moved.count === 0) throw new AppError(409, 'Someone else has just decided this request');
      await prisma.leaveApproval.create({ data: { orgId, leaveRequestId: request.id, level, approverId: req.user!.id, decision: 'APPROVED' } });
      const nextLabel = levelLabel(flow, level + 1);
      let to: { id: string; name: string; email: string }[] = [];
      const mUser = mgr.get(request.userId);
      if (flow === 'TWO_LEVEL' && mUser) {
        const up = await reportingManager(orgId, mUser);
        if (up && up.userId !== req.user!.id) to = [{ id: up.userId, name: up.name, email: up.email }];
      }
      if (!to.length) to = (await orgWideApprovers(orgId, 'hr.leave.update')).filter(u => u.id !== req.user!.id && u.id !== request.userId);
      for (const u of to) {
        createNotification({ orgId, userId: u.id, type: 'LEAVE_REQUESTED', title: `${request.user.name}'s ${request.leaveType.name} needs ${nextLabel} approval`, body: `${fmt(request.startDate)} → ${fmt(request.endDate)} (${Number(request.days)} days). Step 1 approved by ${req.user!.email}.`, entityType: 'LEAVE_REQUEST', entityId: request.id }).catch(() => {});
      }
      logAction(req.user!.id, 'UPDATE', 'LeaveRequest', request.id, { action: 'approved_step', level });
      sseManager.broadcastAll(orgId, SSEEvent.LEAVE_UPDATED, { id: request.id, userId: request.userId, type: 'decided' });
      const fresh = await prisma.leaveRequest.findUnique({ where: { id: request.id }, include });
      return res.json({ ...fresh, waitingOn: nextLabel });
    }

    // Conditional on still PENDING at this step, so two approvers clicking at once can't both decide it.
    const claimed = await prisma.leaveRequest.updateMany({ where: { id: request.id, status: 'PENDING', approvalLevel: level }, data: { status: approve ? 'APPROVED' : 'REJECTED' } });
    if (claimed.count === 0) throw new AppError(409, 'Someone else has just decided this request');
    await prisma.leaveApproval.create({ data: { orgId, leaveRequestId: request.id, level, approverId: req.user!.id, decision: approve ? 'APPROVED' : 'REJECTED', note: rejectionReason } });
    const updated = await prisma.leaveRequest.update({
      where: { id: request.id },
      data: {
        status: approve ? 'APPROVED' : 'REJECTED',
        decidedBy: req.user!.id,
        decidedAt: new Date(),
        rejectionReason,
      },
      include,
    });

    logAction(req.user!.id, 'UPDATE', 'LeaveRequest', request.id, { action: approve ? 'approved' : 'rejected' });
    sseManager.broadcastAll(orgId, SSEEvent.LEAVE_UPDATED, { id: request.id, userId: request.userId, type: 'decided' });
    if (approve) syncApprovedLeave(orgId, req.user!.id, request.userId, request.startDate, request.endDate, request.id).catch(() => {});

    await prisma.notification.create({
      data: {
        orgId, userId: request.userId, type: 'STATUS_CHANGE',
        title: `Your ${request.leaveType.name} request was ${approve ? 'approved' : 'rejected'}`,
        body: rejectionReason,
        entityId: request.id, entityType: 'LEAVE_REQUEST',
      },
    });
    const requester = await prisma.user.findUnique({ where: { id: request.userId } });
    if (requester) {
      sendMail({
        ...emailTemplates.leaveDecision(requester.email, requester.name, request.leaveType.name, fmt(request.startDate), fmt(request.endDate), approve, rejectionReason),
        orgId,
      }).catch(() => {});
    }

    res.json(updated);
  } catch (err) { next(err); }
}

export const approveRequest = (req: AuthRequest, res: Response, next: NextFunction) => decide(req, res, next, true);
export const rejectRequest  = (req: AuthRequest, res: Response, next: NextFunction) => decide(req, res, next, false);


// ─── Admin leave control ─────────────────────────────────────────────────────

const OnBehalfSchema = RequestSchema.extend({ userId: z.string(), autoApprove: z.boolean().optional() });

/** POST /hr/leave/requests/on-behalf — a manager applies for an employee; optionally approved immediately. Audited. */
export async function applyOnBehalf(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const data = OnBehalfSchema.parse(req.body);
    const [target, leaveType] = await Promise.all([prisma.user.findFirst({ where: { id: data.userId, orgId } }), prisma.leaveType.findFirst({ where: { id: data.leaveTypeId, orgId, isActive: true } })]);
    if (!target || !leaveType) throw new AppError(404, 'Employee or leave type not found');
    const startDate = parseD(data.startDate); const endDate = data.halfDay ? startDate : parseD(data.endDate);
    if (endDate < startDate) throw new AppError(400, 'End date must be on or after the start date');
    if (await findOverlap(orgId, data.userId, startDate, endDate, !!data.halfDay, data.halfDayPeriod)) throw new AppError(400, 'The employee already has leave on those dates');
    if (data.userId === req.user!.id && data.autoApprove !== false) throw new AppError(403, "You can't approve your own leave — apply normally so your manager decides");
    const { days, byYear } = await leaveDays(orgId, data.userId, leaveType, startDate, endDate, !!data.halfDay);
    const approve = data.autoApprove !== false;
    await assertLeaveRules(orgId, data.userId, leaveType, startDate, days, true);
    await assertBalance(orgId, data.userId, leaveType, byYear, { countPending: !approve });
    const request = await prisma.leaveRequest.create({
      data: {
        orgId, userId: data.userId, leaveTypeId: data.leaveTypeId, startDate, endDate, days, halfDay: !!data.halfDay, halfDayPeriod: data.halfDay ? (data.halfDayPeriod ?? 'AM') : null,
        reason: data.reason, appliedBy: req.user!.id,
        ...(approve ? { status: 'APPROVED', decidedBy: req.user!.id, decidedAt: new Date() } : {}),
      }, include,
    });
    await audit(orgId, req.user!.id, { userId: data.userId, date: startDate, entityType: 'LEAVE_REQUEST', entityId: request.id, action: 'LEAVE_APPLY_ON_BEHALF', after: { leaveType: leaveType.name, startDate: fmt(startDate), endDate: fmt(endDate), days, status: request.status }, reason: data.reason ?? null });
    if (approve) syncApprovedLeave(orgId, req.user!.id, data.userId, startDate, endDate, request.id).catch(() => {});
    sseManager.broadcastAll(orgId, SSEEvent.LEAVE_UPDATED, { id: request.id, userId: data.userId, type: 'created' });
    res.status(201).json(request);
  } catch (err) { next(err); }
}

const ModifySchema = z.object({
  leaveTypeId: z.string().optional(),
  startDate: z.string().optional(),
  endDate: z.string().optional(),
  halfDay: z.boolean().optional(),
  halfDayPeriod: z.enum(['AM', 'PM']).optional(),
  reason: z.string().optional(),
  changeReason: z.string().min(1),
});

/** PATCH /hr/leave/requests/:id — a manager modifies a pending or approved request (dates, type, half day). Audited. */
export async function modifyRequest(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const data = ModifySchema.parse(req.body);
    const request = await prisma.leaveRequest.findFirst({ where: { id: req.params.id, orgId }, include });
    if (request) assertNotOwnRecord(req, request.userId, 'modify leave');
    if (!request) throw new AppError(404, 'Leave request not found');
    if (!['PENDING', 'APPROVED'].includes(request.status)) throw new AppError(400, 'Only pending or approved requests can be modified');
    const startDate = data.startDate ? parseD(data.startDate) : request.startDate;
    const halfDay = data.halfDay ?? request.halfDay;
    const endDate = halfDay ? startDate : data.endDate ? parseD(data.endDate) : request.endDate;
    if (endDate < startDate) throw new AppError(400, 'End date must be on or after the start date');
    const newType = data.leaveTypeId && data.leaveTypeId !== request.leaveTypeId
      ? await prisma.leaveType.findFirst({ where: { id: data.leaveTypeId, orgId, isActive: true } })
      : request.leaveType;
    if (!newType) throw new AppError(404, 'Leave type not found');
    if (halfDay && !newType.allowHalfDay) throw new AppError(400, `${newType.name} cannot be taken as a half day`);
    if (await findOverlap(orgId, request.userId, startDate, endDate, halfDay, data.halfDayPeriod ?? request.halfDayPeriod, request.id)) throw new AppError(400, 'The employee already has other leave on those dates');
    const { days, byYear } = await leaveDays(orgId, request.userId, newType, startDate, endDate, halfDay);
    await assertLeaveRules(orgId, request.userId, newType, startDate, days, true);
    // Check the new figure against the balance without this request's own days:
    // an approved request's days are in "used", so free them for the check.
    if (request.status === 'APPROVED') {
      const old = await countLeaveDays(orgId, request.userId, request.startDate, request.endDate, request.halfDay, { sandwich: request.leaveType.sandwichRule });
      if (newType.id === request.leaveTypeId) for (const [y, d] of Object.entries(old.byYear)) byYear[Number(y)] = Math.max(0, (byYear[Number(y)] ?? 0) - d);
    }
    await assertBalance(orgId, request.userId, newType, byYear, { excludeRequestId: request.id, countPending: request.status === 'PENDING' });
    const before = { leaveTypeId: request.leaveTypeId, startDate: fmt(request.startDate), endDate: fmt(request.endDate), days: Number(request.days), halfDay: request.halfDay };
    const updated = await prisma.leaveRequest.update({
      where: { id: request.id },
      data: { leaveTypeId: data.leaveTypeId ?? request.leaveTypeId, startDate, endDate, days, halfDay, halfDayPeriod: halfDay ? (data.halfDayPeriod ?? request.halfDayPeriod ?? 'AM') : null, reason: data.reason ?? request.reason },
      include,
    });
    await audit(orgId, req.user!.id, { userId: request.userId, date: startDate, entityType: 'LEAVE_REQUEST', entityId: request.id, action: 'LEAVE_MODIFY', before, after: { leaveTypeId: updated.leaveTypeId, startDate: fmt(startDate), endDate: fmt(endDate), days, halfDay }, reason: data.changeReason });
    // Recompute both the old and the new range so stale LEAVE days are cleared
    const lo = new Date(Math.min(request.startDate.getTime(), startDate.getTime())), hi = new Date(Math.max(request.endDate.getTime(), endDate.getTime()));
    if (updated.status === 'APPROVED') syncApprovedLeave(orgId, req.user!.id, request.userId, startDate, endDate, request.id, lo, hi).catch(() => {});
    sseManager.broadcastAll(orgId, SSEEvent.LEAVE_UPDATED, { id: request.id, userId: request.userId, type: 'modified' });
    res.json(updated);
  } catch (err) { next(err); }
}

/** POST /hr/leave/requests/:id/admin-cancel — a manager cancels a pending OR approved request (balance is restored; attendance recomputed). Audited. */
export async function adminCancel(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const { reason } = z.object({ reason: z.string().min(1) }).parse(req.body);
    const request = await prisma.leaveRequest.findFirst({ where: { id: req.params.id, orgId }, include });
    if (!request) throw new AppError(404, 'Leave request not found');
    if (!['PENDING', 'APPROVED'].includes(request.status)) throw new AppError(400, `This request is already ${request.status.toLowerCase()}`);
    const updated = await prisma.leaveRequest.update({ where: { id: request.id }, data: { status: 'CANCELLED', cancelledBy: req.user!.id, cancelledAt: new Date(), cancelReason: reason }, include });
    await audit(orgId, req.user!.id, { userId: request.userId, date: request.startDate, entityType: 'LEAVE_REQUEST', entityId: request.id, action: 'LEAVE_CANCEL', before: { status: request.status }, after: { status: 'CANCELLED' }, reason });
    computeDays(orgId, request.userId, request.startDate, request.endDate).catch(() => {});
    await prisma.notification.create({ data: { orgId, userId: request.userId, type: 'STATUS_CHANGE', title: `Your ${request.leaveType.name} (${fmt(request.startDate)}) was cancelled by ${req.user!.email}`, body: reason, entityId: request.id, entityType: 'LEAVE_REQUEST' } });
    sseManager.broadcastAll(orgId, SSEEvent.LEAVE_UPDATED, { id: request.id, userId: request.userId, type: 'cancelled' });
    res.json(updated);
  } catch (err) { next(err); }
}

const ConvertSchema = z.object({ userId: z.string(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), leaveTypeId: z.string(), halfDay: z.boolean().optional(), halfDayPeriod: z.enum(['AM', 'PM']).optional(), reason: z.string().min(1) });

/** POST /hr/leave/convert — turn an absent/LOP/half day into approved leave (e.g. employee forgot to apply). Audited. */
export async function convertAttendanceToLeave(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const data = ConvertSchema.parse(req.body);
    assertNotOwnRecord(req, data.userId, 'convert an absence to leave');
    const [target, leaveType] = await Promise.all([prisma.user.findFirst({ where: { id: data.userId, orgId } }), prisma.leaveType.findFirst({ where: { id: data.leaveTypeId, orgId, isActive: true } })]);
    if (!target || !leaveType) throw new AppError(404, 'Employee or leave type not found');
    const date = parseD(data.date);
    if (data.halfDay && !leaveType.allowHalfDay) throw new AppError(400, `${leaveType.name} cannot be taken as a half day`);
    if (await findOverlap(orgId, data.userId, date, date, !!data.halfDay, data.halfDayPeriod)) throw new AppError(400, 'There is already leave on that date');
    // Same rules as any other leave: a weekly off or holiday takes nothing,
    // and the balance must cover it.
    const { days: leaveTaken, byYear } = await leaveDays(orgId, data.userId, leaveType, date, date, !!data.halfDay);
    await assertBalance(orgId, data.userId, leaveType, byYear, { countPending: false });
    const dayBefore = await prisma.attendanceDay.findUnique({ where: { userId_date: { userId: data.userId, date } } });
    const request = await prisma.leaveRequest.create({
      data: { orgId, userId: data.userId, leaveTypeId: data.leaveTypeId, startDate: date, endDate: date, days: leaveTaken, halfDay: !!data.halfDay, halfDayPeriod: data.halfDay ? (data.halfDayPeriod ?? 'AM') : null, reason: data.reason, appliedBy: req.user!.id, status: 'APPROVED', decidedBy: req.user!.id, decidedAt: new Date() },
      include,
    });
    // Drop any manual override so the engine reflects the leave
    await prisma.attendanceDay.deleteMany({ where: { userId: data.userId, date, source: 'MANUAL' } });
    const { days } = await computeDays(orgId, data.userId, date, date);
    await audit(orgId, req.user!.id, { userId: data.userId, date, entityType: 'ATTENDANCE_DAY', entityId: days[0]?.id, action: 'CONVERT_TO_LEAVE', before: dayBefore ? { status: dayBefore.status } : null, after: { status: days[0]?.status, leaveType: leaveType.name, requestId: request.id }, reason: data.reason });
    sseManager.broadcastAll(orgId, SSEEvent.ATTENDANCE_UPDATED, { userId: data.userId, type: 'corrected' });
    res.status(201).json({ request, day: days[0] });
  } catch (err) { next(err); }
}

// ─── Cancelling approved leave (employee asks, reporting line decides) ──────

/** POST /hr/leave/requests/:id/request-cancel { reason } — the employee asks to cancel approved leave */
export async function requestCancel(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const { reason } = z.object({ reason: z.string().trim().min(3, 'Say briefly why').max(500) }).parse(req.body);
    const request = await prisma.leaveRequest.findFirst({ where: { id: req.params.id, orgId }, include });
    if (!request) throw new AppError(404, 'Leave request not found');
    if (request.userId !== req.user!.id) throw new AppError(403, 'You can only ask to cancel your own leave');
    if (request.status !== 'APPROVED') throw new AppError(400, request.status === 'PENDING' ? 'This request is still pending — cancel it directly' : `This request is already ${request.status.toLowerCase()}`);
    if (request.cancelRequestStatus === 'PENDING') throw new AppError(400, 'You have already asked to cancel this leave');
    const updated = await prisma.leaveRequest.update({
      where: { id: request.id },
      data: { cancelRequestStatus: 'PENDING', cancelRequestedAt: new Date(), cancelRequestReason: reason, cancelDecisionNote: null },
      include,
    });
    const manager = await reportingManager(orgId, request.userId);
    const to: { id: string }[] = manager ? [{ id: manager.userId }] : await orgWideApprovers(orgId, 'hr.leave.update');
    // Whoever the leave was sent to (team lead, department head…) hears too.
    if (request.sentToId && !to.some(t => t.id === request.sentToId)) to.push({ id: request.sentToId });
    for (const m of to) {
      if (m.id === request.userId) continue;
      createNotification({ orgId, userId: m.id, type: 'LEAVE_REQUESTED', title: `${request.user.name} wants to cancel approved ${request.leaveType.name}`, body: `${fmt(request.startDate)} → ${fmt(request.endDate)}: ${reason}. Open Leave → Approvals.`, entityType: 'LEAVE_REQUEST', entityId: request.id }).catch(() => {});
    }
    logAction(req.user!.id, 'UPDATE', 'LeaveRequest', request.id, { action: 'cancel_requested' });
    sseManager.broadcastAll(orgId, SSEEvent.LEAVE_UPDATED, { id: request.id, userId: request.userId, type: 'cancel_requested' });
    res.json(updated);
  } catch (err) { next(err); }
}

/** POST /hr/leave/requests/:id/cancel-decision { approve, note } — reporting line / HR decides a cancellation request */
export async function decideCancel(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const { approve, note } = z.object({ approve: z.boolean(), note: z.string().trim().max(500).optional() }).parse(req.body);
    const request = await prisma.leaveRequest.findFirst({ where: { id: req.params.id, orgId }, include });
    if (!request) throw new AppError(404, 'Leave request not found');
    if (request.status !== 'APPROVED' || request.cancelRequestStatus !== 'PENDING') throw new AppError(400, 'There is no cancellation request waiting on this leave');
    const access = await approverAccess(req, request.userId, 'hr.leave.update');
    if (access.self) throw new AppError(403, "You can't decide your own cancellation request");
    if (!access.canDecide && request.sentToId !== req.user!.id) throw new AppError(403, "Only the person this leave was sent to, this person's manager (or someone above them), HR or an admin can decide this");
    if (!approve && !note) throw new AppError(400, 'Give a reason for refusing');

    const claimed = await prisma.leaveRequest.updateMany({
      where: { id: request.id, status: 'APPROVED', cancelRequestStatus: 'PENDING' },
      data: approve
        ? { status: 'CANCELLED', cancelRequestStatus: 'APPROVED', cancelledBy: req.user!.id, cancelledAt: new Date(), cancelReason: request.cancelRequestReason, cancelDecisionNote: note ?? null }
        : { cancelRequestStatus: 'REJECTED', cancelDecisionNote: note ?? null },
    });
    if (claimed.count === 0) throw new AppError(409, 'Someone else has just decided this');
    const updated = await prisma.leaveRequest.findUnique({ where: { id: request.id }, include });
    if (approve) {
      await audit(orgId, req.user!.id, { userId: request.userId, date: request.startDate, entityType: 'LEAVE_REQUEST', entityId: request.id, action: 'LEAVE_CANCEL', before: { status: 'APPROVED' }, after: { status: 'CANCELLED' }, reason: `Cancellation requested: ${request.cancelRequestReason}${note ? ` — ${note}` : ''}` });
      computeDays(orgId, request.userId, request.startDate, request.endDate).catch(() => {});
    }
    createNotification({ orgId, userId: request.userId, type: 'STATUS_CHANGE', title: `Your request to cancel ${request.leaveType.name} (${fmt(request.startDate)}) was ${approve ? 'approved — the days are back in your balance' : 'refused'}`, body: note, entityType: 'LEAVE_REQUEST', entityId: request.id }).catch(() => {});
    logAction(req.user!.id, 'UPDATE', 'LeaveRequest', request.id, { action: approve ? 'cancel_approved' : 'cancel_refused' });
    sseManager.broadcastAll(orgId, SSEEvent.LEAVE_UPDATED, { id: request.id, userId: request.userId, type: 'cancel_decided' });
    res.json(updated);
  } catch (err) { next(err); }
}

// ─── Supporting documents (medical certificate etc.) ─────────────────────────
// Kept out of the generic /attachments routes: only the requester, people
// above them and HR may see a leave document.

async function leaveForDocs(req: AuthRequest) {
  const request = await prisma.leaveRequest.findFirst({ where: { id: req.params.id, orgId: req.user!.orgId } });
  if (!request) throw new AppError(404, 'Leave request not found');
  const access = await approverAccess(req, request.userId, 'hr.leave.read');
  // Whoever the request was sent to may read its documents too.
  if (!access.canView && request.sentToId !== req.user!.id) throw new AppError(404, 'Leave request not found');
  return { request, access };
}

/** GET /hr/leave/requests/:id/documents */
export async function listDocuments(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const { request } = await leaveForDocs(req);
    const rows = await prisma.attachment.findMany({ where: { entityType: 'LEAVE_REQUEST', entityId: request.id }, orderBy: { createdAt: 'desc' }, select: { id: true, fileName: true, fileSize: true, mimeType: true, createdAt: true, uploader: { select: { id: true, name: true } } } });
    res.json(rows);
  } catch (err) { next(err); }
}

/** POST /hr/leave/requests/:id/documents (multipart "file") — the requester or HR attaches a document */
export async function uploadDocument(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const { request, access } = await leaveForDocs(req);
    if (!access.self && !access.orgWide) throw new AppError(403, 'Only the employee or HR can attach documents to this leave');
    if (!['PENDING', 'APPROVED'].includes(request.status)) throw new AppError(400, `This request is ${request.status.toLowerCase()}`);
    const file = (req as any).file as Express.Multer.File | undefined;
    if (!file) throw new AppError(400, 'No file uploaded');
    const fileName = sanitiseFilename(file.originalname);
    assertUploadAllowed(fileName, file.size);
    const uploaded = await storage.uploadAttachment(req.user!.orgId, { buffer: file.buffer, filename: fileName, mimeType: file.mimetype });
    try {
      const row = await prisma.attachment.create({
        data: { entityType: 'LEAVE_REQUEST', entityId: request.id, uploaderId: req.user!.id, fileName, fileUrl: uploaded.fileUrl, provider: uploaded.provider, providerFileId: uploaded.providerFileId, fileSize: file.size, mimeType: file.mimetype },
        select: { id: true, fileName: true, fileSize: true, mimeType: true, createdAt: true },
      });
      logAction(req.user!.id, 'CREATE', 'Attachment', row.id, { leaveRequestId: request.id });
      res.status(201).json(row);
    } catch (err) {
      await storage.deleteAttachmentFile(req.user!.orgId, uploaded.provider, uploaded.providerFileId).catch(() => {});
      throw err;
    }
  } catch (err) { next(err); }
}

/** GET /hr/leave/requests/:id/documents/:docId/download */
export async function downloadDocument(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const { request } = await leaveForDocs(req);
    const doc = await prisma.attachment.findFirst({ where: { id: req.params.docId, entityType: 'LEAVE_REQUEST', entityId: request.id } });
    if (!doc) throw new AppError(404, 'Document not found');
    const buffer = await storage.downloadAttachment(req.user!.orgId, doc.provider, doc.providerFileId);
    const safe = sanitiseFilename(doc.fileName);
    res.setHeader('Content-Type', doc.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${safe.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(safe)}`);
    res.send(buffer);
  } catch (err) { next(err); }
}

// ─── Encashment (HR pays out unused days) ────────────────────────────────────

const EncashSchema = z.object({ userId: z.string(), leaveTypeId: z.string(), year: z.number().int().min(2000).max(2100), days: z.number().positive().max(365), note: z.string().trim().min(1).max(500) });

/** POST /hr/leave/encash — records days paid out; they leave the balance. Audited. */
export async function encash(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const data = EncashSchema.parse(req.body);
    if (data.userId === req.user!.id) throw new AppError(403, "You can't encash your own leave");
    if (Math.round(data.days * 2) !== data.days * 2) throw new AppError(400, 'Days must be whole or half days');
    const [user, type] = await Promise.all([prisma.user.findFirst({ where: { id: data.userId, orgId } }), prisma.leaveType.findFirst({ where: { id: data.leaveTypeId, orgId } })]);
    if (!user || !type) throw new AppError(404, 'User or leave type not found');
    if (!type.encashable) throw new AppError(400, `${type.name} isn't set up as encashable (Leave settings)`);
    if (type.isUnlimited) throw new AppError(400, "An unlimited leave type can't be encashed");
    const bal = (await computeBalances(orgId, data.userId, data.year)).find(b => b.leaveType.id === type.id);
    const remaining = bal?.remaining ?? 0;
    if (data.days > remaining) throw new AppError(400, `Only ${remaining} day${remaining === 1 ? '' : 's'} of ${type.name} left for ${data.year}`);
    const row = await prisma.leaveBalanceAdjustment.create({ data: { orgId, userId: data.userId, leaveTypeId: type.id, year: data.year, days: -data.days, kind: 'ENCASHMENT', reason: data.note, createdBy: req.user!.id } });
    await audit(orgId, req.user!.id, { userId: data.userId, entityType: 'LEAVE_BALANCE', entityId: row.id, action: 'LEAVE_ENCASH', after: { leaveType: type.name, year: data.year, days: data.days }, reason: data.note });
    createNotification({ orgId, userId: data.userId, type: 'STATUS_CHANGE', title: `${data.days} day${data.days === 1 ? '' : 's'} of ${type.name} (${data.year}) encashed`, body: data.note, entityType: 'LEAVE_BALANCE', entityId: row.id }).catch(() => {});
    res.status(201).json(row);
  } catch (err) { next(err); }
}

/** GET /hr/leave/approvers — who the caller can send a leave request to; the first one is the default. */
export async function listApprovers(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    res.json(await leaveApproverOptions(req.user!.orgId, req.user!.id));
  } catch (err) { next(err); }
}
