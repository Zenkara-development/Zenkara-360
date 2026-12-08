import { Response, NextFunction } from 'express';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '../../../utils/prisma';

/** The global client or an interactive-transaction client — write helpers accept either. */
type Db = typeof prisma | Prisma.TransactionClient;
/** Remote DB (Neon) round-trips add up; the 5s default is too tight for a payslip rebuild. */
const TX_OPTS = { timeout: 30_000, maxWait: 10_000 };
import { isOrgWide, isPayrollAdmin, assertNotOwnRecord } from '../../../middleware/requireAccess';
import { AuthRequest } from '../../../middleware/authenticate';
import { AppError } from '../../../middleware/errorHandler';
import { logAction } from '../../../utils/auditLog';
import { ensureDefaultComponents, computePayslip, periodFor, defaultPeriodInputs, inputsFromAttendance, type Overrides } from '../../../utils/payrollEngine';
import { payrollSummary } from '../../../utils/attendanceRegister';
import { ensureDefaultCycle, employeeContext, toDef } from './payrollConfig.controller';
import { ensureDefaultTemplate, resolveTemplate } from './payslipTemplates.controller';


// ─── Salary Structures ───────────────────────────────────────────────────────

const structureInclude = {
  user: { select: { id: true, name: true, email: true, department: true, avatarUrl: true } },
};

const StructureSchema = z.object({
  userId:          z.string(),
  basic:           z.coerce.number().min(0),
  hra:             z.coerce.number().min(0).default(0),
  allowances:      z.coerce.number().min(0).default(0),
  pfPercent:       z.coerce.number().min(0).max(100).default(12),
  professionalTax: z.coerce.number().min(0).default(0),
  otherDeductions: z.coerce.number().min(0).default(0),
  effectiveFrom:   z.string(), // YYYY-MM-DD
});

function parseDateOnly(s: string): Date {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

/** GET /hr/payroll/structures — every employee's current active salary structure (managers only) */
export async function listStructures(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const structures = await prisma.salaryStructure.findMany({
      where: { orgId: req.user!.orgId, isActive: true },
      include: structureInclude,
      orderBy: { user: { name: 'asc' } },
    });
    res.json(structures);
  } catch (err) { next(err); }
}

/** POST /hr/payroll/structures — set (or revise) an employee's salary structure.
 *  Any existing active structure for that employee is deactivated first, so
 *  payslips already generated keep pointing at the structure that was
 *  actually in effect at the time — this is a revision, not an in-place edit. */
export async function upsertStructure(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const data = StructureSchema.parse(req.body);

    const employee = await prisma.user.findFirst({ where: { id: data.userId, orgId, isActive: true } });
    if (!employee) throw new AppError(404, 'Employee not found');

    const [, structure] = await prisma.$transaction([
      prisma.salaryStructure.updateMany({ where: { orgId, userId: data.userId, isActive: true }, data: { isActive: false } }),
      prisma.salaryStructure.create({
        data: {
          orgId,
          userId: data.userId,
          basic: data.basic,
          hra: data.hra,
          allowances: data.allowances,
          pfPercent: data.pfPercent,
          professionalTax: data.professionalTax,
          otherDeductions: data.otherDeductions,
          effectiveFrom: parseDateOnly(data.effectiveFrom),
        },
        include: structureInclude,
      }),
    ]);

    logAction(req.user!.id, 'CREATE', 'SalaryStructure', structure.id, { userId: data.userId });
    res.status(201).json(structure);
  } catch (err) { next(err); }
}

/** DELETE /hr/payroll/structures/:id — take an employee off payroll (e.g. offboarding); soft-delete, keeps history */
export async function deactivateStructure(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const existing = await prisma.salaryStructure.findFirst({ where: { id: req.params.id, orgId: req.user!.orgId } });
    if (!existing) throw new AppError(404, 'Salary structure not found');
    await prisma.salaryStructure.update({ where: { id: existing.id }, data: { isActive: false } });
    res.json({ message: 'Salary structure deactivated' });
  } catch (err) { next(err); }
}

// ─── Payroll Runs (component-based, draft → review → finalise) ───────────────

const RunSchema = z.object({
  /** Cycle to run; default cycle when omitted */
  payrollCycleId: z.string().optional(),
  /** ATTENDANCE (default) derives paid/LOP/OT days from the attendance register; CALENDAR pays every day. */
  attendanceMode: z.enum(['ATTENDANCE', 'CALENDAR']).optional(),
  /** Any date inside the period to run (default: the period before today's) */
  on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  // Legacy monthly shape still accepted
  month: z.coerce.number().int().min(1).max(12).optional(),
  year:  z.coerce.number().int().min(2000).max(2100).optional(),
});

const runInclude = {
  runByUser: { select: { id: true, name: true } },
  payrollCycle: { select: { id: true, name: true, frequency: true } },
  payslips: { include: { user: { select: { id: true, name: true, avatarUrl: true, department: true } }, lines: { orderBy: { displayOrder: 'asc' as const } } }, orderBy: { user: { name: 'asc' as const } } },
};

/** Per-org display number, e.g. "PAY-2026-08-0001". One more than the highest
 *  number already used for that month. Counting rows instead (as before) handed
 *  out a number that was already taken once a recalculation had deleted and
 *  rebuilt a payslip. */
async function nextPayslipNumber(orgId: string, year: number, month: number, db: Db = prisma): Promise<string> {
  const prefix = `PAY-${year}-${String(month).padStart(2, '0')}-`;
  const used = await db.payslip.findMany({ where: { orgId, payslipNumber: { startsWith: prefix } }, select: { payslipNumber: true } });
  const max = used.reduce((m, p) => Math.max(m, Number(p.payslipNumber.slice(prefix.length)) || 0), 0);
  return `${prefix}${String(max + 1).padStart(4, '0')}`;
}

/**
 * One payslip from two or more salary rows that each cover part of the period
 * (a revision mid-month): every line is the day-weighted mix of the parts.
 */
function blendPayslips(parts: { row: SalaryRow; fraction: number; days: number; result: ReturnType<typeof computePayslip> }[]): ReturnType<typeof computePayslip> {
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const split = parts.map(p => `${p.days} day${p.days === 1 ? '' : 's'} from ${p.row.effectiveFrom.toISOString().slice(0, 10)}`).join(' + ');
  const lines = new Map<string, ReturnType<typeof computePayslip>['lines'][number]>();
  for (const p of parts) {
    for (const l of p.result.lines) {
      const prev = lines.get(l.code);
      if (prev) prev.amount += l.amount * p.fraction;
      else lines.set(l.code, { ...l, amount: l.amount * p.fraction, basis: `${l.basis} · salary revised: ${split}` });
    }
  }
  const all = [...lines.values()].map(l => ({ ...l, amount: r2(l.amount) })).sort((a, b) => a.displayOrder - b.displayOrder);
  const sum = (cat: string) => r2(all.filter(l => l.category === cat).reduce((s, l) => s + l.amount, 0));
  const earnings = sum('EARNING'), deductions = sum('DEDUCTION'), reimbursements = sum('REIMBURSEMENT'), employerContributions = sum('EMPLOYER_CONTRIBUTION');
  return {
    lines: all,
    totals: { earnings, deductions, reimbursements, employerContributions, gross: earnings, net: r2(earnings + reimbursements - deductions) },
    vars: parts[parts.length - 1].result.vars,
    warnings: [...new Set(parts.flatMap(p => p.result.warnings))],
  };
}

type SalaryRow = { id: string; userId: string; overrides: any; ctcAnnual: any; currency: string; effectiveFrom: Date; createdAt: Date };
const DAY_MS = 86_400_000;

/**
 * The salary rows that pay a period, each with the share of the period's
 * calendar days it covers. Normally one row. When a revision takes effect
 * inside the period, the old and new salary are split by days.
 *
 * Rows are picked by `effectiveFrom`, not by which one is active today, so a
 * raise dated next month doesn't leak into this month and re-running an old
 * period uses the salary of that time. A row entered later with the same date
 * replaces the earlier one (a correction). If the first row only starts inside
 * the period (a new joiner) it covers the whole period: attendance already
 * makes the days before joining unpaid.
 */
async function salarySegments(orgId: string, userId: string, start: Date, end: Date, db: Db = prisma): Promise<{ row: SalaryRow; fraction: number; days: number }[]> {
  const rows = await db.employeeSalary.findMany({
    where: { orgId, userId, effectiveFrom: { lte: end } },
    orderBy: [{ effectiveFrom: 'asc' }, { createdAt: 'asc' }],
    select: { id: true, userId: true, overrides: true, ctcAnnual: true, currency: true, effectiveFrom: true, createdAt: true },
  });
  if (!rows.length) return [];
  // Latest-entered row per effective date wins.
  const byDate = new Map<number, SalaryRow>();
  for (const r of rows) byDate.set(r.effectiveFrom.getTime(), r);
  const dated = [...byDate.values()].sort((a, b) => a.effectiveFrom.getTime() - b.effectiveFrom.getTime());
  const base = [...dated].reverse().find(r => r.effectiveFrom.getTime() <= start.getTime()) ?? dated[0];
  const changes = dated.filter(r => r.effectiveFrom.getTime() > start.getTime() && r !== base);
  const total = Math.round((end.getTime() - start.getTime()) / DAY_MS) + 1;
  const out: { row: SalaryRow; fraction: number; days: number }[] = [];
  let from = start, current = base;
  for (const c of changes) {
    const days = Math.round((c.effectiveFrom.getTime() - from.getTime()) / DAY_MS);
    if (days > 0) out.push({ row: current, fraction: days / total, days });
    from = c.effectiveFrom; current = c;
  }
  const days = Math.round((end.getTime() - from.getTime()) / DAY_MS) + 1;
  out.push({ row: current, fraction: days / total, days });
  return out;
}

/**
 * Users to pay for a period in a cycle: everyone with an active salary in the
 * cycle whose login is on, plus people who left during or after the period
 * (their login is off by now, but they're owed a final payslip).
 */
async function payableUserIds(orgId: string, cycleId: string, start: Date): Promise<string[]> {
  const rows = await prisma.employeeSalary.findMany({
    where: {
      orgId, isActive: true, payrollCycleId: cycleId,
      user: { OR: [{ isActive: true }, { employee: { lastWorkingDate: { gte: start } } }] },
    },
    select: { userId: true },
  });
  return [...new Set(rows.map(r => r.userId))];
}

/** Compute + write one employee's payslip (draft) for a run. */
async function buildPayslip(orgId: string, run: { id: string; periodStart: Date; periodEnd: Date; month: number; year: number; payrollCycleId: string | null; attendanceMode?: string | null }, userId: string, comps: any[], cycle: any, db: Db = prisma, keepNumber?: string) {
  const segments = await salarySegments(orgId, userId, run.periodStart, run.periodEnd, db);
  if (!segments.length) return null; // salary starts after this period
  const es = segments[segments.length - 1].row;
  const period = periodFor(cycle, run.periodStart);
  const useAttendance = (run.attendanceMode ?? 'ATTENDANCE') !== 'CALENDAR';
  let inputs = defaultPeriodInputs(period);
  let attendanceSummary: any = { source: 'calendar' };
  if (useAttendance) {
    // A leaver isn't paid for days after their last working day, even ones
    // still in the future when payroll is run early.
    const emp = await db.employee.findFirst({ where: { orgId, userId }, select: { lastWorkingDate: true, employmentStatus: true } });
    const paidUntil = emp?.lastWorkingDate && (emp.employmentStatus === 'NOTICE_PERIOD' || emp.employmentStatus === 'EXITED') ? emp.lastWorkingDate : undefined;
    const s = await payrollSummary(orgId, es.userId, run.periodStart, run.periodEnd, new Date(), { paidUntil });
    inputs = inputsFromAttendance(period, s);
    attendanceSummary = {
      source: 'attendance', policyGroup: s.policyGroupName, byStatus: s.byStatus, absentDays: s.absentDays, unpaidLeaveDays: s.unpaidLeaveDays,
      lateCount: s.lateCount, lateConversion: s.lateConversion, futureDaysAssumedPaid: s.futureDaysAssumedPaid, manualCorrections: s.manualCorrections,
      ...(paidUntil ? { lastWorkingDate: paidUntil.toISOString().slice(0, 10), daysAfterLeaving: s.daysAfterLeaving } : {}),
      ...(s.pendingLeaveDays ? { pendingLeaveDays: s.pendingLeaveDays } : {}),
    };
  }
  const ctx = await employeeContext(orgId, es.userId);
  const defs = comps.map(toDef);
  const parts = segments.map(s => ({ ...s, result: computePayslip(defs, (s.row.overrides ?? {}) as Overrides, ctx, inputs, s.row.ctcAnnual != null ? Number(s.row.ctcAnnual) : null) }));
  const result = parts.length === 1 ? parts[0].result : blendPayslips(parts);
  const g = (code: string) => result.lines.find(l => l.code === code)?.amount ?? 0;
  const payslipNumber = keepNumber ?? await nextPayslipNumber(orgId, run.year, run.month, db);
  return db.payslip.create({
    data: {
      orgId, userId: es.userId, payrollRunId: run.id, employeeSalaryId: es.id, payslipNumber,
      month: run.month, year: run.year, periodStart: run.periodStart, periodEnd: run.periodEnd, currency: es.currency,
      workingDays: inputs.workingDays, presentDays: inputs.presentDays, paidDays: inputs.paidDays, leaveDays: inputs.leaveDays,
      lopDays: inputs.lopDays, halfDays: inputs.halfDays, overtimeHours: inputs.overtimeHours,
      attendanceSummary: { ...attendanceSummary, warnings: result.warnings },
      // legacy denormalised columns so older views keep working
      basic: g('BASIC'), hra: g('HRA'), allowances: Math.max(0, result.totals.earnings - g('BASIC') - g('HRA')),
      grossPay: result.totals.earnings, pf: g('PF_EMP'), professionalTax: g('PT'),
      otherDeductions: Math.max(0, result.totals.deductions - g('PF_EMP') - g('PT')),
      totalDeductions: result.totals.deductions, netPay: result.totals.net,
      totalEarnings: result.totals.earnings, totalReimbursements: result.totals.reimbursements, employerContributions: result.totals.employerContributions,
      status: 'DRAFT',
      lines: { create: result.lines.map(l => ({ code: l.code, name: l.name, category: l.category, amount: l.amount, basis: l.basis, showOnPayslip: l.showOnPayslip, displayOrder: l.displayOrder })) },
    },
  });
}

/** POST /hr/payroll/runs — compute a DRAFT run for a cycle's period. Nothing is issued until finalised. */
export async function runPayroll(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const body = RunSchema.parse(req.body);
    await ensureDefaultComponents(orgId);
    const cycle = body.payrollCycleId
      ? await prisma.payrollCycle.findFirst({ where: { id: body.payrollCycleId, orgId } })
      : await ensureDefaultCycle(orgId);
    if (!cycle) throw new AppError(404, 'Payroll cycle not found');
    if (!cycle.isActive) throw new AppError(400, `The ${cycle.name} cycle is inactive — make it active before running payroll on it`);

    const on = body.on ? parseDateOnly(body.on)
      : body.month && body.year ? new Date(Date.UTC(body.year, body.month - 1, 1))
      : new Date(periodFor(cycle, new Date()).start.getTime() - 86_400_000); // previous period by default
    const period = periodFor(cycle, on);
    const month = period.start.getUTCMonth() + 1, year = period.start.getUTCFullYear();

    const existing = await prisma.payrollRun.findFirst({ where: { orgId, payrollCycleId: cycle.id, periodStart: period.start } });
    if (existing) throw new AppError(400, `Payroll for ${period.label} (${cycle.name}) already exists — open it to review or finalise.`);

    const userIds = await payableUserIds(orgId, cycle.id, period.start);
    if (userIds.length === 0) throw new AppError(400, `No employees are assigned to the ${cycle.name} cycle with a salary set up.`);
    const comps = await prisma.salaryComponent.findMany({ where: { orgId } });

    const attendanceMode = body.attendanceMode ?? 'ATTENDANCE';
    let run, built = 0;
    try {
      run = await prisma.payrollRun.create({ data: { orgId, month, year, payrollCycleId: cycle.id, periodStart: period.start, periodEnd: period.end, status: 'DRAFT', runBy: req.user!.id, attendanceMode } });
    } catch (e) {
      // Two simultaneous "Run payroll" clicks both pass the findFirst check
      // above; the (orgId, payrollCycleId, periodStart) unique key stops the second.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new AppError(409, `Payroll for ${period.label} (${cycle.name}) is already being created — refresh to open it.`);
      }
      throw e;
    }
    try {
      for (const uid of userIds) if (await buildPayslip(orgId, { ...run, periodStart: period.start, periodEnd: period.end }, uid, comps, cycle)) built++;
    } catch (e) {
      // Don't leave a half-built run behind — it would block re-running this
      // period ("already exists") with only some employees' payslips in it.
      // Deleting the run cascades to the payslips (and their lines) written so far.
      await prisma.payrollRun.delete({ where: { id: run.id } }).catch(err => console.error('[payroll] cleanup of failed run failed', err));
      throw e;
    }

    if (built === 0) {
      await prisma.payrollRun.delete({ where: { id: run.id } }).catch(() => {});
      throw new AppError(400, `Nobody in the ${cycle.name} cycle has a salary that starts on or before ${period.end.toISOString().slice(0, 10)}.`);
    }
    logAction(req.user!.id, 'CREATE', 'PayrollRun', run.id, { cycle: cycle.name, period: period.label, count: built });
    const full = await prisma.payrollRun.findUnique({ where: { id: run.id }, include: runInclude });
    res.status(201).json(full);
  } catch (err) { next(err); }
}

/** POST /hr/payroll/runs/:id/recalculate — recompute every DRAFT payslip (after changing components/salaries). Adjusted lines are kept. */
export async function recalculateRun(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const run = await prisma.payrollRun.findFirst({ where: { id: req.params.id, orgId }, include: { payslips: { include: { lines: true } }, payrollCycle: true } });
    if (!run) throw new AppError(404, 'Payroll run not found');
    if (run.status !== 'DRAFT') throw new AppError(400, 'Only draft runs can be recalculated');
    const comps = await prisma.salaryComponent.findMany({ where: { orgId } });
    const cycle = run.payrollCycle ?? { frequency: 'MONTHLY' };
    const runInfo = { id: run.id, periodStart: run.periodStart!, periodEnd: run.periodEnd!, month: run.month, year: run.year, payrollCycleId: run.payrollCycleId, attendanceMode: run.attendanceMode };
    for (const p of run.payslips) {
      const adjusted = p.lines.filter(l => l.adjusted).map(l => ({ code: l.code, amount: Number(l.amount) }));
      // Delete + rebuild + re-apply manual adjustments as one unit: before,
      // a failure after the delete lost this employee's payslip and its adjustments.
      await prisma.$transaction(async tx => {
        await tx.payslip.delete({ where: { id: p.id } });
        // Same payslip number as before the rebuild.
        const fresh = await buildPayslip(orgId, runInfo, p.userId, comps, cycle, tx, p.payslipNumber);
        if (!fresh) return; // their salary no longer covers this period
        for (const a of adjusted) {
          // An adjusted component that no longer exists (deleted/deactivated) is dropped, not fatal.
          try { await applyAdjustment(fresh.id, a.code, a.amount, tx); } catch (err) { if (!(err instanceof AppError && err.statusCode === 404)) throw err; }
        }
      }, TX_OPTS);
    }
    // People added to the cycle (or given a salary) since the draft was made.
    if (run.payrollCycleId && run.periodStart) {
      const have = new Set(run.payslips.map(p => p.userId));
      for (const uid of await payableUserIds(orgId, run.payrollCycleId, run.periodStart)) {
        if (!have.has(uid)) await buildPayslip(orgId, runInfo, uid, comps, cycle);
      }
    }
    logAction(req.user!.id, 'UPDATE', 'PayrollRun', run.id, { action: 'recalculate' });
    res.json(await prisma.payrollRun.findUnique({ where: { id: run.id }, include: runInclude }));
  } catch (err) { next(err); }
}

/** Overwrite one line's amount and re-total the payslip. */
async function applyAdjustment(payslipId: string, code: string, amount: number, db: Db = prisma) {
  const line = await db.payslipLine.findFirst({ where: { payslipId, code } });
  if (!line) throw new AppError(404, `Line ${code} not found on this payslip`);
  await db.payslipLine.update({ where: { id: line.id }, data: { amount, adjusted: true } });
  const lines = await db.payslipLine.findMany({ where: { payslipId } });
  const sum = (cat: string) => Math.round(lines.filter(l => l.category === cat).reduce((s, l) => s + Number(l.amount), 0) * 100) / 100;
  const earnings = sum('EARNING'), deductions = sum('DEDUCTION'), reimb = sum('REIMBURSEMENT'), employer = sum('EMPLOYER_CONTRIBUTION');
  const g = (c: string) => Number(lines.find(l => l.code === c)?.amount ?? 0);
  await db.payslip.update({
    where: { id: payslipId },
    data: {
      basic: g('BASIC'), hra: g('HRA'), allowances: Math.max(0, earnings - g('BASIC') - g('HRA')), grossPay: earnings,
      pf: g('PF_EMP'), professionalTax: g('PT'), otherDeductions: Math.max(0, deductions - g('PF_EMP') - g('PT')),
      totalDeductions: deductions, netPay: Math.round((earnings + reimb - deductions) * 100) / 100,
      totalEarnings: earnings, totalReimbursements: reimb, employerContributions: employer,
    },
  });
}

/** PATCH /hr/payroll/runs/:id/payslips/:payslipId — adjust a line during review ({ code, amount }) */
export async function adjustDraftPayslip(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const { code, amount } = z.object({ code: z.string(), amount: z.coerce.number().min(0) }).parse(req.body);
    const payslip = await prisma.payslip.findFirst({ where: { id: req.params.payslipId, payrollRunId: req.params.id, orgId: req.user!.orgId }, include: { payrollRun: true } });
    if (!payslip) throw new AppError(404, 'Payslip not found');
    if (payslip.payrollRun.status !== 'DRAFT') throw new AppError(400, 'Only draft payslips can be adjusted');
    assertNotOwnRecord(req, payslip.userId, 'adjust the payslip');
    await applyAdjustment(payslip.id, code, amount);
    logAction(req.user!.id, 'UPDATE', 'Payslip', payslip.id, { action: 'adjust', code, amount });
    res.json(await prisma.payslip.findUnique({ where: { id: payslip.id }, include: { lines: { orderBy: { displayOrder: 'asc' } }, user: { select: { id: true, name: true } } } }));
  } catch (err) { next(err); }
}

/** DELETE /hr/payroll/runs/:id — discard a draft */
export async function discardRun(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const run = await prisma.payrollRun.findFirst({ where: { id: req.params.id, orgId: req.user!.orgId } });
    if (!run) throw new AppError(404, 'Payroll run not found');
    if (run.status !== 'DRAFT') throw new AppError(400, 'Only draft runs can be discarded');
    // Conditional delete: if someone finalised it a moment ago, don't wipe issued payslips.
    const removed = await prisma.payrollRun.deleteMany({ where: { id: run.id, status: 'DRAFT' } });
    if (removed.count !== 1) throw new AppError(409, 'This run was just finalised — it can no longer be discarded');
    logAction(req.user!.id, 'DELETE', 'PayrollRun', run.id, {});
    res.json({ ok: true });
  } catch (err) { next(err); }
}

/** POST /hr/payroll/runs/:id/finalize — issue the payslips (DRAFT → PROCESSED) */
export async function finalizeRun(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const run = await prisma.payrollRun.findFirst({ where: { id: req.params.id, orgId: req.user!.orgId } });
    if (!run) throw new AppError(404, 'Payroll run not found');
    if (run.status !== 'DRAFT') throw new AppError(400, 'This run is already finalised');
    // Pin each payslip to the template that applies to the employee today, so
    // later template edits never restyle an issued document.
    const slips = await prisma.payslip.findMany({ where: { payrollRunId: run.id }, select: { id: true, userId: true } });
    const pins: { id: string; templateId: string }[] = [];
    for (const s of slips) {
      const emp = await prisma.employee.findFirst({ where: { orgId: run.orgId, userId: s.userId }, select: { departmentId: true, locationId: true, employmentType: true } });
      const t = await resolveTemplate(run.orgId, emp);
      pins.push({ id: s.id, templateId: t.id });
    }
    await prisma.$transaction(async tx => {
      // Claim the run with a conditional update: of two users finalizing at
      // once, only one sees count === 1; the other is told it's already done
      // (and its transaction rolls back) instead of both "succeeding".
      const claimed = await tx.payrollRun.updateMany({ where: { id: run.id, status: 'DRAFT' }, data: { status: 'PROCESSED', finalizedAt: new Date() } });
      if (claimed.count !== 1) throw new AppError(409, 'This run was just finalised by someone else');
      for (const p of pins) await tx.payslip.update({ where: { id: p.id }, data: { status: 'GENERATED', templateId: p.templateId } });
    }, TX_OPTS);
    logAction(req.user!.id, 'UPDATE', 'PayrollRun', run.id, { action: 'finalize' });
    res.json(await prisma.payrollRun.findUnique({ where: { id: run.id }, include: runInclude }));
  } catch (err) { next(err); }
}

/** GET /hr/payroll/runs — managers only */
export async function listRuns(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const runs = await prisma.payrollRun.findMany({
      where: { orgId: req.user!.orgId },
      include: { runByUser: { select: { id: true, name: true } }, payrollCycle: { select: { id: true, name: true, frequency: true } }, _count: { select: { payslips: true } } },
      orderBy: [{ periodStart: 'desc' }, { year: 'desc' }, { month: 'desc' }],
    });
    res.json(runs);
  } catch (err) { next(err); }
}

/** GET /hr/payroll/runs/:id — managers only */
export async function getRun(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const run = await prisma.payrollRun.findFirst({ where: { id: req.params.id, orgId: req.user!.orgId }, include: runInclude });
    if (!run) throw new AppError(404, 'Payroll run not found');
    res.json(run);
  } catch (err) { next(err); }
}

/** PATCH /hr/payroll/runs/:id/mark-paid — marks the run and every one of its still-GENERATED payslips as PAID */
export async function markRunPaid(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const run = await prisma.payrollRun.findFirst({ where: { id: req.params.id, orgId: req.user!.orgId } });
    if (!run) throw new AppError(404, 'Payroll run not found');
    if (run.status === 'DRAFT') throw new AppError(400, 'Finalise the run before marking it paid');

    const paidAt = new Date();
    await prisma.$transaction([
      prisma.payslip.updateMany({ where: { payrollRunId: run.id, status: 'GENERATED' }, data: { status: 'PAID', paidAt } }),
      prisma.payrollRun.update({ where: { id: run.id }, data: { status: 'PAID' } }),
    ]);

    logAction(req.user!.id, 'UPDATE', 'PayrollRun', run.id, { action: 'marked paid' });
    const full = await prisma.payrollRun.findUnique({ where: { id: run.id }, include: runInclude });
    res.json(full);
  } catch (err) { next(err); }
}

// ─── Payslips ────────────────────────────────────────────────────────────────

const payslipInclude = {
  user: { select: { id: true, name: true, email: true, department: true, avatarUrl: true } },
  org: { select: { name: true } },
  lines: { orderBy: { displayOrder: 'asc' as const } },
  payrollRun: { select: { id: true, status: true, periodStart: true, periodEnd: true, payrollCycle: { select: { name: true, frequency: true } } } },
};

/** GET /hr/payroll/payslips — self sees own; managers can pass ?scope=org to see everyone's */
export async function listPayslips(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const { scope, userId, month, year } = req.query as Record<string, string>;
    const isManager = await isPayrollAdmin(req, 'hr.payslip.read');

    const where: any = { orgId };
    if (isManager && scope === 'org') {
      if (userId) where.userId = userId;
    } else {
      where.userId = req.user!.id;
      where.status = { not: 'DRAFT' }; // drafts are visible to managers only, in the run review
    }
    if (month) where.month = Number(month);
    if (year) where.year = Number(year);

    const payslips = await prisma.payslip.findMany({
      where, include: payslipInclude,
      orderBy: [{ year: 'desc' }, { month: 'desc' }],
    });
    res.json(payslips);
  } catch (err) { next(err); }
}

/** GET /hr/payroll/payslips/:id — an employee can only view their own; managers can view anyone's */
export async function getPayslip(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const payslip = await prisma.payslip.findFirst({ where: { id: req.params.id, orgId: req.user!.orgId }, include: payslipInclude });
    if (!payslip) throw new AppError(404, 'Payslip not found');
    const isManager = await isPayrollAdmin(req, 'hr.payslip.read');
    if (!isManager && payslip.userId !== req.user!.id) throw new AppError(403, 'You can only view your own payslips');
    if (!isManager && payslip.status === 'DRAFT') throw new AppError(404, 'Payslip not found');
    res.json(payslip);
  } catch (err) { next(err); }
}

/** PATCH /hr/payroll/payslips/:id/mark-paid — managers only */
export async function markPayslipPaid(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const payslip = await prisma.payslip.findFirst({ where: { id: req.params.id, orgId: req.user!.orgId } });
    if (!payslip) throw new AppError(404, 'Payslip not found');
    // Only an issued payslip can be paid. A draft one would become visible to
    // the employee and then be deleted by the next recalculation.
    if (payslip.status === 'PAID') throw new AppError(400, 'This payslip is already marked paid');
    if (payslip.status !== 'GENERATED') throw new AppError(400, 'Finalise the payroll run before marking its payslips paid');
    const claimed = await prisma.payslip.updateMany({ where: { id: payslip.id, status: 'GENERATED' }, data: { status: 'PAID', paidAt: new Date() } });
    if (claimed.count !== 1) throw new AppError(409, 'This payslip changed a moment ago — refresh and try again');
    const updated = await prisma.payslip.findUnique({ where: { id: payslip.id }, include: payslipInclude });
    logAction(req.user!.id, 'UPDATE', 'Payslip', payslip.id, { action: 'marked paid' });
    res.json(updated);
  } catch (err) { next(err); }
}

// ─── Legacy single-template endpoints (kept for older clients) ──────────────
// The default template is what GET /template returns; PUT /template edits it.
// Full multi-template management lives in payslipTemplates.controller.ts.

const LegacyTemplateSchema = z.object({
  companyName:    z.preprocess(v => (v === '' ? null : v), z.string().nullable().optional()),
  companyAddress: z.preprocess(v => (v === '' ? null : v), z.string().nullable().optional()),
  logoUrl:        z.preprocess(v => (v === '' ? null : v), z.string().url().nullable().optional()),
  primaryColor:   z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  footerNote:     z.preprocess(v => (v === '' ? null : v), z.string().nullable().optional()),
  showSignature:  z.boolean().optional(),
  signatureLabel: z.string().optional(),
});

/** GET /hr/payroll/template — the org's default template */
export async function getTemplate(req: AuthRequest, res: Response, next: NextFunction) {
  try { res.json(await ensureDefaultTemplate(req.user!.orgId)); } catch (err) { next(err); }
}

/** PUT /hr/payroll/template — edit the default template's letterhead fields */
export async function saveTemplate(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const data = LegacyTemplateSchema.parse(req.body);
    const t = await ensureDefaultTemplate(req.user!.orgId);
    const template = await prisma.payslipTemplate.update({ where: { id: t.id }, data: data as any });
    logAction(req.user!.id, 'UPDATE', 'PayslipTemplate', template.id, {});
    res.json(template);
  } catch (err) { next(err); }
}
