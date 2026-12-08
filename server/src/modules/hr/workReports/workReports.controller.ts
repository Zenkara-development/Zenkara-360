import { Response, NextFunction } from 'express';
import { z } from 'zod';
import { prisma } from '../../../utils/prisma';
import { AuthRequest } from '../../../middleware/authenticate';
import { AppError } from '../../../middleware/errorHandler';
import { isOrgWide } from '../../../middleware/requireAccess';
import { getPermCtx } from '../../../utils/permissions';
import { isMissingTable } from '../../../utils/designationLadder';
import { createNotification } from '../../notifications/notifications.controller';
import { logAction } from '../../../utils/auditLog';

/**
 * Work reports that travel up the reporting line.
 *
 *   Team Member writes today's (or this week's) report → submits →
 *   it lands with their reporting manager (Employee.managerId) →
 *   the manager approves it or sends it back with a comment →
 *   the author fixes and resubmits.
 *
 * Visibility: the author; everyone above them in the reporting chain
 * (PermCtx.reportEmployeeIds is the transitive list of people under you);
 * and org-wide roles (HR Manager, Super Admin, Executive) via hr.workreport.read.
 */

type ReportType = 'DAILY' | 'WEEKLY';

const NOT_MIGRATED = 'Work reports are not set up on this database yet (migration pending).';

function guard(fn: (req: AuthRequest, res: Response) => Promise<unknown>) {
  return (req: AuthRequest, res: Response, next: NextFunction) =>
    fn(req, res).catch(err => next(isMissingTable(err) ? new AppError(503, NOT_MIGRATED) : err));
}

/** 'YYYY-MM-DD' → UTC midnight; WEEKLY snaps to that week's Monday. */
export function periodStartFor(type: ReportType, date?: string): Date {
  const base = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00Z`) : todayUtc();
  if (Number.isNaN(base.getTime())) throw new AppError(400, 'Invalid date');
  if (type === 'WEEKLY') {
    const dow = (base.getUTCDay() + 6) % 7; // Monday = 0
    base.setUTCDate(base.getUTCDate() - dow);
  }
  return base;
}

function todayUtc(): Date {
  const d = new Date();
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
}

const dateKey = (d: Date) => d.toISOString().slice(0, 10);

async function myEmployee(req: AuthRequest) {
  const me = await prisma.employee.findFirst({
    where: { orgId: req.user!.orgId, userId: req.user!.id },
    select: { id: true, displayName: true, managerId: true, designation: true,
      manager: { select: { id: true, displayName: true, designation: true, userId: true } } },
  });
  if (!me) throw new AppError(400, "Your login isn't linked to an employee record yet — ask HR to add you on the People page.");
  return me;
}

const reportInclude = {
  employee: { select: { id: true, displayName: true, designation: true, employeeCode: true, userId: true, managerId: true } },
  reviewer: { select: { id: true, displayName: true, designation: true } },
} as const;

function shape(r: any) {
  return r && { ...r, periodStart: dateKey(r.periodStart) };
}

async function access(req: AuthRequest, report: { employeeId: string }) {
  const ctx = await getPermCtx(req.user!);
  const own = ctx.employeeId === report.employeeId;
  const above = ctx.reportEmployeeIds.includes(report.employeeId);
  const orgRead = await isOrgWide(req, 'hr.workreport.read');
  const orgReview = await isOrgWide(req, 'hr.workreport.update');
  return { own, canView: own || above || orgRead, canReview: !own && (above || orgReview) };
}

// ─── My reports ─────────────────────────────────────────────────────────────

/** GET /work-reports/mine?type=DAILY&limit=30 — my history, newest first. */
export const listMine = guard(async (req, res) => {
  const me = await myEmployee(req);
  const type = req.query.type === 'WEEKLY' ? 'WEEKLY' : req.query.type === 'DAILY' ? 'DAILY' : undefined;
  const rows = await prisma.workReport.findMany({
    where: { orgId: req.user!.orgId, employeeId: me.id, ...(type ? { type } : {}) },
    include: reportInclude,
    orderBy: { periodStart: 'desc' },
    take: Math.min(100, Number(req.query.limit) || 30),
  });
  res.json({ data: rows.map(shape) });
});

/** GET /work-reports/mine/current?type=DAILY&date=YYYY-MM-DD — the report for one period (or null) and who it goes to. */
export const getMineForPeriod = guard(async (req, res) => {
  const me = await myEmployee(req);
  const type: ReportType = req.query.type === 'WEEKLY' ? 'WEEKLY' : 'DAILY';
  const periodStart = periodStartFor(type, req.query.date as string | undefined);
  const report = await prisma.workReport.findUnique({
    where: { employeeId_type_periodStart: { employeeId: me.id, type, periodStart } },
    include: reportInclude,
  });
  res.json({
    type,
    periodStart: dateKey(periodStart),
    report: shape(report),
    reportsTo: me.manager ? { id: me.manager.id, displayName: me.manager.displayName, designation: me.manager.designation } : null,
  });
});

const SaveSchema = z.object({
  type: z.enum(['DAILY', 'WEEKLY']).default('DAILY'),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  summary: z.string().trim().min(1, 'Write what you worked on').max(10_000),
  plans: z.string().trim().max(5_000).optional().nullable(),
  blockers: z.string().trim().max(5_000).optional().nullable(),
  hoursWorked: z.coerce.number().min(0).max(24 * 7).optional().nullable(),
  submit: z.boolean().optional(),
});

/** PUT /work-reports/mine — save a draft for a period, optionally submitting it in the same call. */
export const saveMine = guard(async (req, res) => {
  const me = await myEmployee(req);
  const body = SaveSchema.parse(req.body);
  const periodStart = periodStartFor(body.type, body.date);
  // One day of slack: the browser sends its *local* date, which runs ahead of
  // UTC east of Greenwich (in India, 00:00–05:30 IST is still "yesterday" in UTC).
  if (periodStart.getTime() > todayUtc().getTime() + 86_400_000) throw new AppError(400, "You can't write a report for a future date");

  const key = { employeeId: me.id, type: body.type, periodStart };
  const existing = await prisma.workReport.findUnique({ where: { employeeId_type_periodStart: key } });
  if (existing && (existing.status === 'SUBMITTED' || existing.status === 'APPROVED')) {
    throw new AppError(409, existing.status === 'APPROVED'
      ? 'This report has already been approved and can no longer be edited.'
      : 'This report is waiting for review. You can edit it again if your manager asks for changes.');
  }

  const content = {
    summary: body.summary,
    plans: body.plans || null,
    blockers: body.blockers || null,
    hoursWorked: body.hoursWorked ?? null,
  };
  const submitting = !!body.submit;
  const report = await prisma.workReport.upsert({
    where: { employeeId_type_periodStart: key },
    create: {
      orgId: req.user!.orgId, ...key, ...content,
      ...(submitting ? { status: 'SUBMITTED', submittedAt: new Date(), reviewerId: me.managerId } : {}),
    },
    update: {
      ...content,
      ...(submitting ? { status: 'SUBMITTED', submittedAt: new Date(), reviewerId: me.managerId, reviewComment: existing?.reviewComment ?? null } : {}),
    },
    include: reportInclude,
  });

  if (submitting) await afterSubmit(req, report, me, !!existing?.reviewComment);
  res.json(shape(report));
});

/** POST /work-reports/:id/submit — submit an existing draft. */
export const submit = guard(async (req, res) => {
  const me = await myEmployee(req);
  const existing = await prisma.workReport.findFirst({ where: { id: req.params.id, orgId: req.user!.orgId, employeeId: me.id } });
  if (!existing) throw new AppError(404, 'Report not found');
  // Conditional claim: a double click submits (and notifies) once.
  const { count } = await prisma.workReport.updateMany({
    where: { id: existing.id, status: { in: ['DRAFT', 'CHANGES_REQUESTED'] } },
    data: { status: 'SUBMITTED', submittedAt: new Date(), reviewerId: me.managerId },
  });
  if (count !== 1) throw new AppError(409, 'This report has already been submitted');
  const report = await prisma.workReport.findUnique({ where: { id: existing.id }, include: reportInclude });
  await afterSubmit(req, report!, me, existing.status === 'CHANGES_REQUESTED');
  res.json(shape(report));
});

async function afterSubmit(
  req: AuthRequest,
  report: { id: string; type: string; periodStart: Date },
  me: Awaited<ReturnType<typeof myEmployee>>,
  resubmission: boolean,
) {
  logAction(req.user!.id, 'UPDATE', 'WorkReport', report.id, { action: resubmission ? 'RESUBMIT' : 'SUBMIT' });
  if (!me.manager?.userId) return; // top of the chain (e.g. CEO) — nobody to send it to
  const label = report.type === 'WEEKLY' ? `weekly report (week of ${dateKey(report.periodStart)})` : `daily report for ${dateKey(report.periodStart)}`;
  await createNotification({
    orgId: req.user!.orgId,
    userId: me.manager.userId,
    type: 'WORK_REPORT_SUBMITTED',
    title: `${me.displayName} ${resubmission ? 'resubmitted' : 'submitted'} their ${label}`,
    body: 'Open Work Reports → Team to review it.',
    entityType: 'WORK_REPORT',
    entityId: report.id,
  }).catch(() => {});
}

// ─── Team (manager / HR) ────────────────────────────────────────────────────

/**
 * GET /work-reports/team?type=DAILY&date=YYYY-MM-DD&scope=direct|chain|org
 * One row per person with their report for that period (or none yet).
 *  - direct: people who report to me
 *  - chain:  everyone under me, at any depth (the roll-up)
 *  - org:    everyone (HR / org-wide roles only)
 */
export const team = guard(async (req, res) => {
  const orgId = req.user!.orgId;
  const type: ReportType = req.query.type === 'WEEKLY' ? 'WEEKLY' : 'DAILY';
  const periodStart = periodStartFor(type, req.query.date as string | undefined);
  const scope = (['direct', 'chain', 'org'] as const).find(s => s === req.query.scope) ?? 'direct';
  const ctx = await getPermCtx(req.user!);
  const orgWide = await isOrgWide(req, 'hr.workreport.read');

  let where: any;
  if (scope === 'org') {
    if (!orgWide) throw new AppError(403, 'Only HR and org-wide roles can see every report');
    where = { orgId };
  } else if (scope === 'chain') {
    where = { orgId, id: { in: ctx.reportEmployeeIds } };
  } else {
    if (!ctx.employeeId) return res.json({ type, periodStart: dateKey(periodStart), scope, orgWide, rows: [], counts: emptyCounts() });
    where = { orgId, managerId: ctx.employeeId };
  }
  where.employmentStatus = { not: 'EXITED' };
  if (ctx.employeeId) where.NOT = { id: ctx.employeeId };

  const people = await prisma.employee.findMany({
    where,
    select: { id: true, displayName: true, designation: true, employeeCode: true,
      manager: { select: { id: true, displayName: true } } },
    orderBy: { displayName: 'asc' },
  });
  const reports = await prisma.workReport.findMany({
    where: { orgId, type, periodStart, employeeId: { in: people.map(p => p.id) } },
    include: reportInclude,
  });
  const byEmp = new Map(reports.map(r => [r.employeeId, r]));
  const rows = people.map(p => {
    const r = byEmp.get(p.id);
    // A draft is the author's private work-in-progress: show it as "not submitted".
    const visible = r && r.status !== 'DRAFT' ? shape(r) : null;
    return { employee: p, report: visible, status: visible ? visible.status : 'NOT_SUBMITTED' };
  });
  const counts = emptyCounts();
  for (const r of rows) counts[r.status as keyof typeof counts]++;
  res.json({ type, periodStart: dateKey(periodStart), scope, orgWide, rows, counts });
});

function emptyCounts() {
  return { NOT_SUBMITTED: 0, SUBMITTED: 0, APPROVED: 0, CHANGES_REQUESTED: 0 };
}

/** GET /work-reports/pending — submitted reports waiting for me to review. */
export const pending = guard(async (req, res) => {
  const ctx = await getPermCtx(req.user!);
  if (!ctx.employeeId) return res.json({ data: [], total: 0 });
  const rows = await prisma.workReport.findMany({
    where: { orgId: req.user!.orgId, reviewerId: ctx.employeeId, status: 'SUBMITTED' },
    include: reportInclude,
    orderBy: { submittedAt: 'asc' },
    take: 100,
  });
  res.json({ data: rows.map(shape), total: rows.length });
});

/** GET /work-reports/:id */
export const getOne = guard(async (req, res) => {
  const report = await prisma.workReport.findFirst({ where: { id: req.params.id, orgId: req.user!.orgId }, include: reportInclude });
  if (!report) throw new AppError(404, 'Report not found');
  const a = await access(req, report);
  if (!a.canView || (!a.own && report.status === 'DRAFT')) throw new AppError(404, 'Report not found');
  res.json({ ...shape(report), canReview: a.canReview && report.status === 'SUBMITTED' });
});

const ReviewSchema = z.object({
  action: z.enum(['APPROVE', 'REQUEST_CHANGES']),
  comment: z.string().trim().max(5_000).optional().nullable(),
});

/** POST /work-reports/:id/review — approve, or send back with a comment. */
export const review = guard(async (req, res) => {
  const body = ReviewSchema.parse(req.body);
  if (body.action === 'REQUEST_CHANGES' && !body.comment) {
    throw new AppError(400, 'Say what needs to change so they can fix it');
  }
  const report = await prisma.workReport.findFirst({ where: { id: req.params.id, orgId: req.user!.orgId }, include: reportInclude });
  if (!report) throw new AppError(404, 'Report not found');
  const a = await access(req, report);
  if (a.own) throw new AppError(403, "You can't review your own report");
  if (!a.canView || report.status === 'DRAFT') throw new AppError(404, 'Report not found');
  if (!a.canReview) throw new AppError(403, 'Only someone above this person in the reporting line (or HR) can review it');

  const status = body.action === 'APPROVE' ? 'APPROVED' : 'CHANGES_REQUESTED';
  const { count } = await prisma.workReport.updateMany({
    where: { id: report.id, status: 'SUBMITTED' },
    data: { status, reviewedAt: new Date(), reviewedByUserId: req.user!.id, reviewComment: body.comment || null },
  });
  if (count !== 1) throw new AppError(409, 'This report was already reviewed or is no longer waiting for review');

  logAction(req.user!.id, 'UPDATE', 'WorkReport', report.id, { action: body.action });
  const reviewer = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { name: true } });
  if (report.employee.userId) {
    const when = report.type === 'WEEKLY' ? `weekly report (week of ${dateKey(report.periodStart)})` : `daily report for ${dateKey(report.periodStart)}`;
    await createNotification({
      orgId: req.user!.orgId,
      userId: report.employee.userId,
      type: status === 'APPROVED' ? 'WORK_REPORT_APPROVED' : 'WORK_REPORT_CHANGES_REQUESTED',
      title: status === 'APPROVED'
        ? `${reviewer?.name ?? 'Your manager'} approved your ${when}`
        : `${reviewer?.name ?? 'Your manager'} asked for changes to your ${when}`,
      body: body.comment || undefined,
      entityType: 'WORK_REPORT',
      entityId: report.id,
    }).catch(() => {});
  }
  const updated = await prisma.workReport.findUnique({ where: { id: report.id }, include: reportInclude });
  res.json(shape(updated));
});
