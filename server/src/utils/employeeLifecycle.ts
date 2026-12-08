// ─── Employee lifecycle helpers ──────────────────────────────────────────────
//
// Shared by HR → Employees and People: checks on the ids an employee record
// points at, Indian statutory/bank formats, the job-change diff that feeds the
// profile's history, and finishing exits whose last working day has passed.

import { prisma } from './prisma';
import { AppError } from '../middleware/errorHandler';
import { invalidatePermCtx } from './permissions';
import { logAction } from './auditLog';
import { todayIn, orgTimezone } from './attendanceRegister';

/**
 * Manager, dotted-line manager, department and location must belong to the
 * same organisation, and a person can't be their own (dotted-line) manager.
 * Only the keys present in `refs` are checked; null clears and is fine.
 */
export async function assertEmployeeRefsInOrg(
  orgId: string,
  refs: { managerId?: string | null; dottedLineManagerId?: string | null; departmentId?: string | null; locationId?: string | null },
  selfId?: string,
): Promise<void> {
  const checks: Array<Promise<void>> = [];
  for (const key of ['managerId', 'dottedLineManagerId'] as const) {
    const id = refs[key];
    if (!id) continue;
    if (selfId && id === selfId) throw new AppError(400, key === 'managerId' ? 'An employee cannot report to themselves' : 'An employee cannot be their own dotted-line manager');
    checks.push(prisma.employee.findFirst({ where: { id, orgId }, select: { id: true, employmentStatus: true } }).then(e => {
      if (!e) throw new AppError(400, key === 'managerId' ? 'That manager was not found in this organisation' : 'That dotted-line manager was not found in this organisation');
      if (e.employmentStatus === 'EXITED') throw new AppError(400, 'That manager has left the organisation');
    }));
  }
  if (refs.departmentId) {
    checks.push(prisma.department.findFirst({ where: { id: refs.departmentId, orgId }, select: { id: true } }).then(d => {
      if (!d) throw new AppError(400, 'That department was not found in this organisation');
    }));
  }
  if (refs.locationId) {
    checks.push(prisma.location.findFirst({ where: { id: refs.locationId, orgId }, select: { id: true } }).then(l => {
      if (!l) throw new AppError(400, 'That location was not found in this organisation');
    }));
  }
  await Promise.all(checks);
}

const STATUTORY: Array<{ key: string; label: string; clean: (v: string) => string; valid: RegExp; hint: string }> = [
  { key: 'taxId', label: 'PAN', clean: v => v.replace(/\s+/g, '').toUpperCase(), valid: /^[A-Z]{5}[0-9]{4}[A-Z]$/, hint: '10 characters, like ABCDE1234F' },
  { key: 'nationalId', label: 'Aadhaar', clean: v => v.replace(/[\s-]+/g, ''), valid: /^[0-9]{12}$/, hint: '12 digits' },
  { key: 'socialSecurityId', label: 'UAN', clean: v => v.replace(/[\s-]+/g, ''), valid: /^[0-9]{12}$/, hint: '12 digits' },
  { key: 'bankIfsc', label: 'IFSC', clean: v => v.replace(/\s+/g, '').toUpperCase(), valid: /^[A-Z]{4}0[A-Z0-9]{6}$/, hint: '11 characters, like HDFC0001234' },
  { key: 'bankAccountNumber', label: 'Bank account number', clean: v => v.replace(/[\s-]+/g, ''), valid: /^[0-9]{6,18}$/, hint: '6–18 digits' },
];

/**
 * Normalises PAN / Aadhaar / UAN / IFSC / account number and rejects ones in
 * the wrong format. A masked value ("••••1234") coming back from a form is
 * dropped rather than written over the real one.
 */
export function normaliseStatutory<T extends Record<string, any>>(data: T): T {
  const out: Record<string, any> = { ...data };
  for (const f of STATUTORY) {
    const v = out[f.key];
    if (typeof v !== 'string') continue;
    if (v.includes('•') || v.includes('*')) { delete out[f.key]; continue; }
    const cleaned = f.clean(v);
    if (!cleaned) { out[f.key] = null; continue; }
    if (!f.valid.test(cleaned)) throw new AppError(400, `${f.label} looks wrong — expected ${f.hint}`);
    out[f.key] = cleaned;
  }
  return out as T;
}

/** Fields whose changes make up someone's job history (transfers, promotions, manager changes). */
export const JOB_FIELDS = ['designation', 'departmentId', 'locationId', 'managerId', 'dottedLineManagerId', 'employmentType', 'employmentStatus', 'workMode', 'costCenter'] as const;

/** {field: {from, to}} for the job fields this update actually changes. */
export function jobChanges(existing: Record<string, any>, data: Record<string, any>): Record<string, { from: unknown; to: unknown }> {
  const out: Record<string, { from: unknown; to: unknown }> = {};
  for (const f of JOB_FIELDS) {
    if (!(f in data) || data[f] === undefined) continue;
    const from = existing[f] ?? null, to = data[f] ?? null;
    if (from !== to) out[f] = { from, to };
  }
  return out;
}

/**
 * The side effects of someone actually having left: login switched off, and
 * department-head / team-lead posts emptied so nothing routes to them.
 */
export async function applyLeaverSideEffects(employee: { id: string; userId: string | null }): Promise<void> {
  await Promise.all([
    employee.userId ? prisma.user.update({ where: { id: employee.userId }, data: { isActive: false } }) : Promise.resolve(),
    prisma.department.updateMany({ where: { headId: employee.id }, data: { headId: null } }),
    prisma.team.updateMany({ where: { leadId: employee.id }, data: { leadId: null } }),
  ]);
  if (employee.userId) invalidatePermCtx(employee.userId);
}

/**
 * Daily: people serving notice whose last working day is before today (in
 * their organisation's time zone) become EXITED, and their login is switched off.
 */
export async function completeDueExits(now = new Date()): Promise<number> {
  const due = await prisma.employee.findMany({
    where: { employmentStatus: 'NOTICE_PERIOD', lastWorkingDate: { not: null } },
    select: { id: true, orgId: true, userId: true, lastWorkingDate: true },
  });
  const tzCache = new Map<string, string>();
  let done = 0;
  for (const e of due) {
    if (!tzCache.has(e.orgId)) tzCache.set(e.orgId, await orgTimezone(e.orgId));
    if (e.lastWorkingDate! >= todayIn(tzCache.get(e.orgId), now)) continue;
    await prisma.employee.update({ where: { id: e.id }, data: { employmentStatus: 'EXITED' } });
    await applyLeaverSideEffects(e);
    const actor = e.userId ?? (await prisma.user.findFirst({ where: { orgId: e.orgId, role: 'SUPER_ADMIN' }, select: { id: true } }))?.id;
    if (actor) logAction(actor, 'UPDATE', 'EMPLOYEE', e.id, { action: 'EXIT_COMPLETED', automatic: true });
    done++;
  }
  return done;
}
