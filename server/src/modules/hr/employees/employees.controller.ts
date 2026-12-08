import { Response, NextFunction } from 'express';
import { z } from 'zod';
import { prisma } from '../../../utils/prisma';
import { assertDesignationChange } from '../../../utils/designationLadder';
import { AuthRequest } from '../../../middleware/authenticate';
import { AppError } from '../../../middleware/errorHandler';
import { parsePagination, paginate } from '../../../utils/pagination';
import { logAction } from '../../../utils/auditLog';
import { encryptSecret, decryptSecretOrPlain } from '../../../utils/crypto';
import { purgeEntityChildren } from '../../../utils/entityCleanup';
import { assertCanManageUser } from '../../../utils/roleRank';
import { assertEmployeeRefsInOrg, normaliseStatutory, jobChanges, applyLeaverSideEffects } from '../../../utils/employeeLifecycle';
import {
  getPermCtx,
  assertCan,
  scopedWhere,
  canAccessRecord,
  redact,
  stripUnwritableFields,
  invalidatePermCtx,
} from '../../../utils/permissions';

/**
 * Employee records — the people side of the platform.
 *
 * Two things here are load-bearing beyond plain CRUD:
 *
 *  1. Every read goes through scopedWhere() + redact(). A manager on scope
 *     TEAM sees their reports; an EMPLOYEE sees themselves; and the bank/tax
 *     columns are masked for everyone except roles explicitly exempted. This
 *     is the first module wired to the permission engine, deliberately — it
 *     holds the data where getting it wrong actually matters.
 *
 *  2. Sensitive columns are encrypted at rest with the same helper used for
 *     mail passwords. Encryption and field permissions solve different
 *     problems and we need both: encryption protects a stolen database dump,
 *     field permissions protect against a logged-in colleague.
 */

const SENSITIVE_COLUMNS = [
  'bankAccountName',
  'bankAccountNumber',
  'bankName',
  'bankIfsc',
  'taxId',
  'nationalId',
  'socialSecurityId',
] as const;

const CreateSchema = z.object({
  employeeCode: z.string().min(1).max(40).optional(),
  userId: z.string().optional().nullable(),
  firstName: z.string().min(1),
  lastName: z.string().optional().nullable(),
  displayName: z.string().optional(),
  workEmail: z.string().email().optional().nullable(),
  personalEmail: z.string().email().optional().nullable(),
  phone: z.string().optional().nullable(),
  alternatePhone: z.string().optional().nullable(),
  dateOfBirth: z.string().optional().nullable(),
  gender: z.string().optional().nullable(),
  maritalStatus: z.string().optional().nullable(),
  bloodGroup: z.string().optional().nullable(),
  photoUrl: z.string().optional().nullable(),
  addressLine1: z.string().optional().nullable(),
  addressLine2: z.string().optional().nullable(),
  city: z.string().optional().nullable(),
  state: z.string().optional().nullable(),
  country: z.string().optional().nullable(),
  postalCode: z.string().optional().nullable(),
  designation: z.string().optional().nullable(),
  departmentId: z.string().optional().nullable(),
  locationId: z.string().optional().nullable(),
  managerId: z.string().optional().nullable(),
  dottedLineManagerId: z.string().optional().nullable(),
  costCenter: z.string().optional().nullable(),
  workMode: z.enum(['ONSITE', 'REMOTE', 'HYBRID']).optional(),
  employmentType: z.enum(['FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERN', 'CONSULTANT', 'TEMPORARY']).optional(),
  employmentStatus: z.enum(['PROBATION', 'ACTIVE', 'ON_LEAVE', 'NOTICE_PERIOD', 'SUSPENDED', 'EXITED']).optional(),
  joiningDate: z.string(),
  probationEndDate: z.string().optional().nullable(),
  confirmationDate: z.string().optional().nullable(),
  bankAccountName: z.string().optional().nullable(),
  bankAccountNumber: z.string().optional().nullable(),
  bankName: z.string().optional().nullable(),
  bankIfsc: z.string().optional().nullable(),
  taxId: z.string().optional().nullable(),
  nationalId: z.string().optional().nullable(),
  socialSecurityId: z.string().optional().nullable(),
});

const UpdateSchema = CreateSchema.partial().extend({ joiningDate: z.string().optional() });

const ExitSchema = z.object({
  resignationDate: z.string().optional().nullable(),
  lastWorkingDate: z.string(),
  exitType: z.enum(['RESIGNATION', 'TERMINATION', 'RETIREMENT', 'END_OF_CONTRACT', 'ABSCONDED']),
  exitReason: z.string().optional().nullable(),
  isRehireEligible: z.boolean().optional(),
  /** Who their direct reports move to. Required when they have any. */
  reassignReportsTo: z.string().optional().nullable(),
});

const listInclude = {
  department: { select: { id: true, name: true } },
  location: { select: { id: true, name: true } },
  manager: { select: { id: true, displayName: true, employeeCode: true } },
  user: { select: { id: true, email: true, role: true, isActive: true } },
};

function toDate(v?: string | null): Date | undefined {
  return v ? new Date(v) : undefined;
}

/** Encrypts the sensitive columns present on an input object, in place. */
function encryptSensitive<T extends Record<string, any>>(data: T): T {
  const out: Record<string, any> = { ...data };
  for (const col of SENSITIVE_COLUMNS) {
    if (typeof out[col] === 'string' && out[col]) out[col] = encryptSecret(out[col]);
  }
  return out as T;
}

/** Decrypts sensitive columns so redact() can then mask them per role. */
function decryptSensitive<T extends Record<string, any>>(row: T): T {
  const out: Record<string, any> = { ...row };
  for (const col of SENSITIVE_COLUMNS) {
    if (typeof out[col] === 'string' && out[col]) {
      try {
        out[col] = decryptSecretOrPlain(out[col]);
      } catch {
        out[col] = null;
      }
    }
  }
  return out as T;
}

/**
 * Next code in the EMP-0001 sequence.
 *
 * Derived from the current max rather than a counter column, so an org that
 * imports employees with their own codes doesn't end up colliding on the next
 * generated one.
 */
async function nextEmployeeCode(orgId: string): Promise<string> {
  const rows = await prisma.employee.findMany({
    where: { orgId, employeeCode: { startsWith: 'EMP-' } },
    select: { employeeCode: true },
    orderBy: { employeeCode: 'desc' },
    take: 1,
  });
  const last = rows[0]?.employeeCode;
  const n = last ? parseInt(last.replace('EMP-', ''), 10) : 0;
  return `EMP-${String((Number.isFinite(n) ? n : 0) + 1).padStart(4, '0')}`;
}

// ─── Read ─────────────────────────────────────────────────────────────────────

export async function list(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const ctx = await getPermCtx(req.user!);
    assertCan(ctx, 'hr.employee.read');

    const orgId = req.user!.orgId;
    const { search, departmentId, locationId, managerId, employmentStatus, employmentType } =
      req.query as Record<string, string>;

    const where: any = {
      orgId,
      ...scopedWhere(ctx, 'employee', 'hr.employee.read'),
    };
    if (departmentId) where.departmentId = departmentId;
    if (locationId) where.locationId = locationId;
    if (managerId) where.managerId = managerId;
    if (employmentStatus) where.employmentStatus = employmentStatus;
    if (employmentType) where.employmentType = employmentType;
    if (search) {
      where.AND = [
        {
          OR: [
            { displayName: { contains: search, mode: 'insensitive' } },
            { employeeCode: { contains: search, mode: 'insensitive' } },
            { workEmail: { contains: search, mode: 'insensitive' } },
            { designation: { contains: search, mode: 'insensitive' } },
          ],
        },
      ];
    }

    const pag = parsePagination(req);
    const [rows, total] = await Promise.all([
      prisma.employee.findMany({
        where,
        include: listInclude,
        orderBy: { displayName: 'asc' },
        take: pag.limit,
        skip: pag.skip,
      }),
      prisma.employee.count({ where }),
    ]);

    const safe = rows.map(r => redact(ctx, 'employee', decryptSensitive(r)));
    res.json(paginate(safe, total, pag));
  } catch (err) {
    next(err);
  }
}

export async function getOne(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const ctx = await getPermCtx(req.user!);
    assertCan(ctx, 'hr.employee.read');

    const employee = await prisma.employee.findFirst({
      where: { id: req.params.id, orgId: req.user!.orgId },
      include: {
        ...listInclude,
        dottedLineManager: { select: { id: true, displayName: true } },
        reports: { select: { id: true, displayName: true, designation: true, employeeCode: true } },
        contacts: true,
        education: true,
        experience: true,
        certifications: true,
        skills: { include: { skill: { select: { id: true, name: true, category: true } } } },
        teamMemberships: { include: { team: { select: { id: true, name: true } } } },
      },
    });
    if (!employee) throw new AppError(404, 'Employee not found');
    if (!canAccessRecord(ctx, 'employee', 'hr.employee.read', employee)) {
      throw new AppError(403, 'Insufficient permissions');
    }

    res.json(redact(ctx, 'employee', decryptSensitive(employee)));
  } catch (err) {
    next(err);
  }
}

/**
 * The org chart, as a nested tree.
 *
 * Built in one query and assembled in memory rather than with a recursive CTE:
 * an org chart is bounded by headcount, headcount fits comfortably in memory,
 * and this keeps the query portable and readable. Employees whose manager is
 * outside the visible set surface as roots so nobody silently disappears from
 * the chart just because their manager left.
 */
export async function orgChart(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const ctx = await getPermCtx(req.user!);
    assertCan(ctx, 'hr.employee.read');

    const rows = await prisma.employee.findMany({
      where: { orgId: req.user!.orgId, employmentStatus: { not: 'EXITED' } },
      select: {
        id: true,
        displayName: true,
        employeeCode: true,
        designation: true,
        photoUrl: true,
        managerId: true,
        department: { select: { id: true, name: true } },
      },
      orderBy: { displayName: 'asc' },
    });

    type Node = (typeof rows)[number] & { reports: Node[] };
    const byId = new Map<string, Node>(rows.map(r => [r.id, { ...r, reports: [] }]));
    const roots: Node[] = [];

    for (const node of byId.values()) {
      const parent = node.managerId ? byId.get(node.managerId) : undefined;
      if (parent && parent.id !== node.id) parent.reports.push(node);
      else roots.push(node);
    }

    res.json({ data: roots, total: rows.length });
  } catch (err) {
    next(err);
  }
}

export async function directReports(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const ctx = await getPermCtx(req.user!);
    assertCan(ctx, 'hr.employee.read');
    // Same rule as the employee list: you only see the reports you could
    // already see one by one (HR everyone, a manager their own reporting line).
    const rows = await prisma.employee.findMany({
      where: { AND: [{ orgId: req.user!.orgId, managerId: req.params.id }, scopedWhere(ctx, 'employee', 'hr.employee.read')] },
      include: listInclude,
      orderBy: { displayName: 'asc' },
    });
    res.json({ data: rows.map(r => redact(ctx, 'employee', decryptSensitive(r))), total: rows.length });
  } catch (err) {
    next(err);
  }
}

export async function stats(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const ctx = await getPermCtx(req.user!);
    assertCan(ctx, 'hr.employee.read');
    const orgId = req.user!.orgId;

    const thirtyDaysAgo = new Date(Date.now() - 30 * 86_400_000);
    const [total, byStatus, byType, byDepartment, recentJoiners, exiting] = await Promise.all([
      prisma.employee.count({ where: { orgId } }),
      prisma.employee.groupBy({ by: ['employmentStatus'], where: { orgId }, _count: { _all: true } }),
      prisma.employee.groupBy({ by: ['employmentType'], where: { orgId }, _count: { _all: true } }),
      prisma.employee.groupBy({ by: ['departmentId'], where: { orgId }, _count: { _all: true } }),
      prisma.employee.count({ where: { orgId, joiningDate: { gte: thirtyDaysAgo } } }),
      prisma.employee.count({ where: { orgId, employmentStatus: 'NOTICE_PERIOD' } }),
    ]);

    const deptNames = await prisma.department.findMany({
      where: { orgId },
      select: { id: true, name: true },
    });
    const nameById = new Map(deptNames.map(d => [d.id, d.name]));

    res.json({
      total,
      recentJoiners,
      exiting,
      byStatus: byStatus.map(s => ({ status: s.employmentStatus, count: s._count._all })),
      byType: byType.map(t => ({ type: t.employmentType, count: t._count._all })),
      byDepartment: byDepartment.map(d => ({
        departmentId: d.departmentId,
        department: d.departmentId ? nameById.get(d.departmentId) ?? 'Unknown' : 'Unassigned',
        count: d._count._all,
      })),
    });
  } catch (err) {
    next(err);
  }
}

/** The caller's own employee record — powers the employee self-service home. */
export async function me(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const ctx = await getPermCtx(req.user!);
    const employee = await prisma.employee.findFirst({
      where: { orgId: req.user!.orgId, userId: req.user!.id },
      include: {
        ...listInclude,
        contacts: true,
        certifications: true,
        skills: { include: { skill: true } },
      },
    });
    if (!employee) {
      // Not an error: plenty of legitimate logins have no employee record.
      res.json({ data: null, message: 'No employee record is linked to this login' });
      return;
    }
    res.json({ data: redact(ctx, 'employee', decryptSensitive(employee)) });
  } catch (err) {
    next(err);
  }
}

// ─── Write ────────────────────────────────────────────────────────────────────

export async function create(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const ctx = await getPermCtx(req.user!);
    assertCan(ctx, 'hr.employee.create');

    const orgId = req.user!.orgId;
    const input = CreateSchema.parse(req.body);
    const data = normaliseStatutory(stripUnwritableFields(ctx, 'employee', input));
    await assertDesignationChange(req, { designation: data.designation, managerId: data.managerId });
    await assertEmployeeRefsInOrg(orgId, data);
    if (data.probationEndDate && data.probationEndDate < input.joiningDate) throw new AppError(400, 'Probation must end after the joining date');

    if (data.userId) {
      const linked = await prisma.employee.findUnique({ where: { userId: data.userId } });
      if (linked) throw new AppError(409, 'That login is already linked to another employee');
      const user = await prisma.user.findFirst({ where: { id: data.userId, orgId } });
      if (!user) throw new AppError(404, 'User not found in this organization');
    }

    const employeeCode = data.employeeCode ?? (await nextEmployeeCode(orgId));
    const displayName = data.displayName ?? [data.firstName, data.lastName].filter(Boolean).join(' ');

    const employee = await prisma.employee.create({
      data: {
        ...encryptSensitive(data),
        orgId,
        employeeCode,
        displayName,
        firstName: data.firstName!,
        joiningDate: new Date(input.joiningDate),
        dateOfBirth: toDate(data.dateOfBirth),
        probationEndDate: toDate(data.probationEndDate),
        confirmationDate: toDate(data.confirmationDate),
        // A probation end date means they start on probation unless told otherwise.
        employmentStatus: data.employmentStatus ?? (data.probationEndDate ? 'PROBATION' : 'ACTIVE'),
        userId: data.userId ?? null,
      },
      include: listInclude,
    });

    logAction(req.user!.id, 'CREATE', 'EMPLOYEE', employee.id, { employeeCode, displayName });
    if (data.userId) invalidatePermCtx(data.userId);

    res.status(201).json(redact(ctx, 'employee', decryptSensitive(employee)));
  } catch (err) {
    next(err);
  }
}

export async function update(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const ctx = await getPermCtx(req.user!);
    assertCan(ctx, 'hr.employee.update');

    const orgId = req.user!.orgId;
    const existing = await prisma.employee.findFirst({ where: { id: req.params.id, orgId } });
    if (!existing) throw new AppError(404, 'Employee not found');
    if (!canAccessRecord(ctx, 'employee', 'hr.employee.update', existing)) {
      throw new AppError(403, 'Insufficient permissions');
    }

    const input = UpdateSchema.parse(req.body);
    const data = normaliseStatutory(stripUnwritableFields(ctx, 'employee', input));
    // Leaving goes through Record exit, so the dates, login and reports are handled.
    if (data.employmentStatus === 'EXITED' && existing.employmentStatus !== 'EXITED') {
      throw new AppError(400, 'Use "Record exit" to mark someone as having left');
    }
    await assertEmployeeRefsInOrg(orgId, data, existing.id);
    const joining = input.joiningDate ?? existing.joiningDate.toISOString().slice(0, 10);
    const probationEnd = data.probationEndDate !== undefined ? data.probationEndDate : existing.probationEndDate?.toISOString().slice(0, 10);
    if (probationEnd && probationEnd < joining) throw new AppError(400, 'Probation must end after the joining date');

    await assertDesignationChange(
      req,
      { designation: data.designation, managerId: data.managerId },
      { id: existing.id, designation: existing.designation, managerId: existing.managerId, userId: existing.userId },
    );

    // A cycle in the reporting line would make resolveReports() and the org
    // chart both wrong, so reject it at the edge rather than defending against
    // it in six read paths.
    if (data.managerId) {
      if (data.managerId === existing.id) throw new AppError(400, 'An employee cannot report to themselves');
      let cursor: string | null = data.managerId;
      for (let i = 0; i < 20 && cursor; i++) {
        if (cursor === existing.id) throw new AppError(400, 'That change would create a reporting loop');
        const next: { managerId: string | null } | null = await prisma.employee.findUnique({
          where: { id: cursor },
          select: { managerId: true },
        });
        cursor = next?.managerId ?? null;
      }
    }

    const displayName =
      data.displayName ??
      (data.firstName || data.lastName
        ? [data.firstName ?? existing.firstName, data.lastName ?? existing.lastName].filter(Boolean).join(' ')
        : undefined);

    const employee = await prisma.employee.update({
      where: { id: existing.id },
      data: {
        ...encryptSensitive(data),
        ...(displayName ? { displayName } : {}),
        ...(input.joiningDate ? { joiningDate: new Date(input.joiningDate) } : {}),
        ...(data.dateOfBirth !== undefined ? { dateOfBirth: toDate(data.dateOfBirth) ?? null } : {}),
        ...(data.probationEndDate !== undefined ? { probationEndDate: toDate(data.probationEndDate) ?? null } : {}),
        ...(data.confirmationDate !== undefined ? { confirmationDate: toDate(data.confirmationDate) ?? null } : {}),
      },
      include: listInclude,
    });

    // Job changes (transfer, promotion, new manager…) are logged with their
    // before/after values: that's what the profile's History tab shows.
    const changes = jobChanges(existing, data);
    logAction(req.user!.id, 'UPDATE', 'EMPLOYEE', employee.id, {
      fields: Object.keys(data),
      ...(Object.keys(changes).length ? { action: 'JOB_CHANGE', changes } : {}),
    });
    if (existing.userId) invalidatePermCtx(existing.userId);
    // A new manager gains a report and the old one loses one — both views change.
    if ('managerId' in changes) {
      const mgrs = await prisma.employee.findMany({
        where: { id: { in: [existing.managerId, data.managerId].filter((v): v is string => !!v) } },
        select: { userId: true },
      });
      for (const m of mgrs) if (m.userId) invalidatePermCtx(m.userId);
    }

    res.json(redact(ctx, 'employee', decryptSensitive(employee)));
  } catch (err) {
    next(err);
  }
}

/**
 * Records an exit.
 *
 * Deliberately does NOT delete anything or reassign ownership — that's the
 * offboarding workflow's job, and conflating "mark this person as leaving"
 * with "transfer their 12 open deals" is how you end up with an irreversible
 * button. This sets the status and dates; the caller then generates the
 * offboarding task set.
 */
export async function recordExit(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const ctx = await getPermCtx(req.user!);
    assertCan(ctx, 'hr.employee.update');

    const orgId = req.user!.orgId;
    const existing = await prisma.employee.findFirst({ where: { id: req.params.id, orgId } });
    if (!existing) throw new AppError(404, 'Employee not found');

    if (existing.employmentStatus === 'EXITED') throw new AppError(400, 'This person has already left');
    if (existing.userId) await assertCanManageUser(req.user!.id, existing.userId);
    if (existing.userId === req.user!.id) throw new AppError(403, "You can't record your own exit — ask another HR person or an admin");

    const input = ExitSchema.parse(req.body);
    const lastWorkingDate = new Date(input.lastWorkingDate);
    const joined = existing.joiningDate.toISOString().slice(0, 10);
    if (input.lastWorkingDate < joined) throw new AppError(400, 'The last working day is before their joining date');
    if (input.resignationDate && input.lastWorkingDate < input.resignationDate) throw new AppError(400, 'The last working day is before the resignation date');

    // Their reports need a new manager, or leave approvals and team views
    // would keep routing to someone who has gone.
    const reportCount = await prisma.employee.count({ where: { orgId, managerId: existing.id, employmentStatus: { not: 'EXITED' } } });
    if (reportCount > 0) {
      if (!input.reassignReportsTo) throw new AppError(400, `${existing.displayName} has ${reportCount} direct report${reportCount === 1 ? '' : 's'} — choose who they will report to`);
      if (input.reassignReportsTo === existing.id) throw new AppError(400, 'Choose someone other than the person leaving');
      await assertEmployeeRefsInOrg(orgId, { managerId: input.reassignReportsTo });
    }

    // "Has left" = last working day before today; on the day itself they are still working.
    const hasLeft = input.lastWorkingDate < new Date().toISOString().slice(0, 10);

    const employee = await prisma.$transaction(async tx => {
      if (reportCount > 0) {
        await tx.employee.updateMany({ where: { orgId, managerId: existing.id, employmentStatus: { not: 'EXITED' } }, data: { managerId: input.reassignReportsTo! } });
      }
      return tx.employee.update({
        where: { id: existing.id },
        data: {
          resignationDate: toDate(input.resignationDate) ?? null,
          lastWorkingDate,
          exitType: input.exitType,
          exitReason: input.exitReason ?? null,
          isRehireEligible: input.isRehireEligible ?? null,
          employmentStatus: hasLeft ? 'EXITED' : 'NOTICE_PERIOD',
        },
        include: listInclude,
      });
    });
    // Login, department-head and team-lead posts end when they have actually
    // left; for a future date the daily job does it (utils/employeeLifecycle.ts).
    if (hasLeft) await applyLeaverSideEffects(existing);
    if (reportCount > 0) {
      const newMgr = await prisma.employee.findUnique({ where: { id: input.reassignReportsTo! }, select: { userId: true } });
      if (newMgr?.userId) invalidatePermCtx(newMgr.userId);
      if (existing.userId) invalidatePermCtx(existing.userId);
    }

    logAction(req.user!.id, 'UPDATE', 'EMPLOYEE', employee.id, {
      action: 'EXIT',
      exitType: input.exitType,
      lastWorkingDate: input.lastWorkingDate,
      ...(reportCount > 0 ? { reportsMovedTo: input.reassignReportsTo, reportCount } : {}),
    });

    res.json(redact(ctx, 'employee', decryptSensitive(employee)));
  } catch (err) {
    next(err);
  }
}

export async function remove(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const ctx = await getPermCtx(req.user!);
    assertCan(ctx, 'hr.employee.delete');

    const orgId = req.user!.orgId;
    const existing = await prisma.employee.findFirst({ where: { id: req.params.id, orgId } });
    if (!existing) throw new AppError(404, 'Employee not found');

    if (existing.userId) {
      await assertCanManageUser(req.user!.id, existing.userId);
      throw new AppError(400, 'This person has a login. Record an exit instead (it keeps their history), or revoke the login first.');
    }

    const reports = await prisma.employee.count({ where: { orgId, managerId: existing.id } });
    if (reports > 0) {
      throw new AppError(
        400,
        `This employee has ${reports} direct report(s). Reassign them before deleting, or record an exit instead.`
      );
    }

    await prisma.employee.delete({ where: { id: existing.id } });
    await purgeEntityChildren('EMPLOYEE', existing.id, orgId);
    logAction(req.user!.id, 'DELETE', 'EMPLOYEE', existing.id, { employeeCode: existing.employeeCode });
    if (existing.userId) invalidatePermCtx(existing.userId);

    res.json({ message: 'Employee deleted' });
  } catch (err) {
    next(err);
  }
}

/** POST /hr/employees/:id/confirm — ends probation: status ACTIVE, confirmation date set. */
export async function confirmEmployee(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const ctx = await getPermCtx(req.user!);
    assertCan(ctx, 'hr.employee.update');
    const orgId = req.user!.orgId;
    const existing = await prisma.employee.findFirst({ where: { id: req.params.id, orgId } });
    if (!existing) throw new AppError(404, 'Employee not found');
    if (!canAccessRecord(ctx, 'employee', 'hr.employee.update', existing)) throw new AppError(403, 'Insufficient permissions');
    if (existing.employmentStatus !== 'PROBATION') throw new AppError(400, 'Only someone on probation can be confirmed');
    if (existing.userId === req.user!.id) throw new AppError(403, "You can't confirm yourself");
    const { confirmationDate } = z.object({ confirmationDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).parse(req.body ?? {});
    const date = confirmationDate ?? new Date().toISOString().slice(0, 10);
    if (date < existing.joiningDate.toISOString().slice(0, 10)) throw new AppError(400, 'Confirmation must be after the joining date');
    const employee = await prisma.employee.update({
      where: { id: existing.id },
      data: { employmentStatus: 'ACTIVE', confirmationDate: new Date(date) },
      include: listInclude,
    });
    logAction(req.user!.id, 'UPDATE', 'EMPLOYEE', employee.id, { action: 'CONFIRMED', confirmationDate: date, changes: { employmentStatus: { from: 'PROBATION', to: 'ACTIVE' } } });
    res.json(redact(ctx, 'employee', decryptSensitive(employee)));
  } catch (err) { next(err); }
}

/** POST /hr/employees/:id/withdraw-exit — cancels an exit while they are still serving notice. */
export async function withdrawExit(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const ctx = await getPermCtx(req.user!);
    assertCan(ctx, 'hr.employee.update');
    const orgId = req.user!.orgId;
    const existing = await prisma.employee.findFirst({ where: { id: req.params.id, orgId } });
    if (!existing) throw new AppError(404, 'Employee not found');
    if (existing.employmentStatus !== 'NOTICE_PERIOD') throw new AppError(400, 'Only an exit still in its notice period can be withdrawn');
    if (existing.userId) await assertCanManageUser(req.user!.id, existing.userId);
    const onProbation = !existing.confirmationDate && !!existing.probationEndDate && existing.probationEndDate > new Date();
    const employee = await prisma.employee.update({
      where: { id: existing.id },
      data: { employmentStatus: onProbation ? 'PROBATION' : 'ACTIVE', resignationDate: null, lastWorkingDate: null, exitType: null, exitReason: null, isRehireEligible: null },
      include: listInclude,
    });
    logAction(req.user!.id, 'UPDATE', 'EMPLOYEE', employee.id, { action: 'EXIT_WITHDRAWN' });
    res.json(redact(ctx, 'employee', decryptSensitive(employee)));
  } catch (err) { next(err); }
}

const HISTORY_LABEL: Record<string, string> = {
  designation: 'Designation', departmentId: 'Department', locationId: 'Location', managerId: 'Reports to',
  dottedLineManagerId: 'Dotted-line manager', employmentType: 'Employment type', employmentStatus: 'Status',
  workMode: 'Work mode', costCenter: 'Cost centre',
};

/**
 * GET /hr/employees/:id/history — job changes, confirmation and exit events,
 * newest first, with ids turned into names. Built from the audit log.
 */
export async function history(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const ctx = await getPermCtx(req.user!);
    assertCan(ctx, 'hr.employee.read');
    const orgId = req.user!.orgId;
    const existing = await prisma.employee.findFirst({ where: { id: req.params.id, orgId } });
    if (!existing) throw new AppError(404, 'Employee not found');
    if (!canAccessRecord(ctx, 'employee', 'hr.employee.read', existing)) throw new AppError(403, 'Insufficient permissions');

    const logs = await prisma.auditLog.findMany({
      where: { entityType: 'EMPLOYEE', entityId: existing.id },
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: { user: { select: { name: true } } },
    });
    const ids = { emp: new Set<string>(), dept: new Set<string>(), loc: new Set<string>() };
    const events = logs.flatMap(l => {
      const c = (l.changes ?? {}) as Record<string, any>;
      const action = c.action as string | undefined;
      if (l.action === 'CREATE') return [{ at: l.createdAt, by: l.user?.name ?? null, kind: 'CREATED', changes: [] as any[] }];
      if (!action || !['JOB_CHANGE', 'CONFIRMED', 'EXIT', 'EXIT_WITHDRAWN', 'EXIT_COMPLETED', 'ASSIGN_ROLE', 'REVOKE_LOGIN'].includes(action)) return [];
      const changes = Object.entries((c.changes ?? {}) as Record<string, { from: unknown; to: unknown }>).map(([field, v]) => {
        for (const x of [v.from, v.to]) if (typeof x === 'string') {
          if (field === 'managerId' || field === 'dottedLineManagerId') ids.emp.add(x);
          if (field === 'departmentId') ids.dept.add(x);
          if (field === 'locationId') ids.loc.add(x);
        }
        return { field, label: HISTORY_LABEL[field] ?? field, from: v.from ?? null, to: v.to ?? null };
      });
      if (action === 'EXIT' && c.reportsMovedTo) ids.emp.add(c.reportsMovedTo);
      return [{ at: l.createdAt, by: l.user?.name ?? (c.automatic ? 'System' : null), kind: action, changes, detail: { exitType: c.exitType, lastWorkingDate: c.lastWorkingDate, confirmationDate: c.confirmationDate, reportsMovedTo: c.reportsMovedTo, reportCount: c.reportCount } }];
    });
    const [emps, depts, locs] = await Promise.all([
      prisma.employee.findMany({ where: { orgId, id: { in: [...ids.emp] } }, select: { id: true, displayName: true } }),
      prisma.department.findMany({ where: { orgId, id: { in: [...ids.dept] } }, select: { id: true, name: true } }),
      prisma.location.findMany({ where: { orgId, id: { in: [...ids.loc] } }, select: { id: true, name: true } }),
    ]);
    const names = new Map<string, string>([...emps.map(e => [e.id, e.displayName] as [string, string]), ...depts.map(d => [d.id, d.name] as [string, string]), ...locs.map(l => [l.id, l.name] as [string, string])]);
    const named = (v: unknown) => (typeof v === 'string' ? names.get(v) ?? v : v);
    res.json({
      data: events.map(e => ({
        ...e,
        changes: e.changes.map((ch: any) => ({ ...ch, from: named(ch.from), to: named(ch.to) })),
        ...((e as any).detail?.reportsMovedTo ? { detail: { ...(e as any).detail, reportsMovedTo: named((e as any).detail.reportsMovedTo) } } : {}),
      })),
    });
  } catch (err) { next(err); }
}

// ─── Sub-resources ────────────────────────────────────────────────────────────

const ContactSchema = z.object({
  name: z.string().min(1),
  relationship: z.string().min(1),
  phone: z.string().min(1),
  email: z.string().email().optional().nullable(),
  address: z.string().optional().nullable(),
  isEmergency: z.boolean().optional(),
  isPrimary: z.boolean().optional(),
});

export async function addContact(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const ctx = await getPermCtx(req.user!);
    assertCan(ctx, 'hr.employee.update');
    const employee = await prisma.employee.findFirst({
      where: { id: req.params.id, orgId: req.user!.orgId },
      select: { id: true },
    });
    if (!employee) throw new AppError(404, 'Employee not found');

    const data = ContactSchema.parse(req.body);
    const row = await prisma.employeeContact.create({ data: { ...data, employeeId: employee.id } });
    res.status(201).json(row);
  } catch (err) {
    next(err);
  }
}

const SkillSchema = z.object({
  skillName: z.string().min(1),
  category: z.string().optional(),
  level: z.number().int().min(1).max(5).optional(),
  yearsExperience: z.number().optional(),
});

/** Attaches a skill, creating the org-level Skill row on first use. */
export async function addSkill(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const ctx = await getPermCtx(req.user!);
    assertCan(ctx, 'hr.employee.update');
    const orgId = req.user!.orgId;

    const employee = await prisma.employee.findFirst({
      where: { id: req.params.id, orgId },
      select: { id: true },
    });
    if (!employee) throw new AppError(404, 'Employee not found');

    const input = SkillSchema.parse(req.body);
    const skill = await prisma.skill.upsert({
      where: { orgId_name: { orgId, name: input.skillName } },
      update: input.category ? { category: input.category } : {},
      create: { orgId, name: input.skillName, category: input.category ?? null },
    });

    const row = await prisma.employeeSkill.upsert({
      where: { employeeId_skillId: { employeeId: employee.id, skillId: skill.id } },
      update: { level: input.level ?? 3, yearsExperience: input.yearsExperience ?? null },
      create: {
        employeeId: employee.id,
        skillId: skill.id,
        level: input.level ?? 3,
        yearsExperience: input.yearsExperience ?? null,
      },
      include: { skill: true },
    });

    res.status(201).json(row);
  } catch (err) {
    next(err);
  }
}

const CertificationSchema = z.object({
  name: z.string().min(1),
  issuer: z.string().optional().nullable(),
  credentialId: z.string().optional().nullable(),
  issuedOn: z.string().optional().nullable(),
  expiresOn: z.string().optional().nullable(),
});

export async function addCertification(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const ctx = await getPermCtx(req.user!);
    assertCan(ctx, 'hr.employee.update');
    const employee = await prisma.employee.findFirst({
      where: { id: req.params.id, orgId: req.user!.orgId },
      select: { id: true },
    });
    if (!employee) throw new AppError(404, 'Employee not found');

    const data = CertificationSchema.parse(req.body);
    const row = await prisma.employeeCertification.create({
      data: {
        employeeId: employee.id,
        name: data.name,
        issuer: data.issuer ?? null,
        credentialId: data.credentialId ?? null,
        issuedOn: toDate(data.issuedOn),
        expiresOn: toDate(data.expiresOn),
      },
    });
    res.status(201).json(row);
  } catch (err) {
    next(err);
  }
}

/**
 * Certifications and documents expiring soon — the HR home's "documents
 * expiring" widget, and the thing that stops a lapsed compliance
 * certification being discovered by an auditor rather than by us.
 */
export async function expiringSoon(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const ctx = await getPermCtx(req.user!);
    assertCan(ctx, 'hr.employee.read');
    const orgId = req.user!.orgId;
    const days = Math.min(365, parseInt(req.query.days as string) || 30);
    const cutoff = new Date(Date.now() + days * 86_400_000);

    const [certs, docs] = await Promise.all([
      prisma.employeeCertification.findMany({
        where: { expiresOn: { gte: new Date(), lte: cutoff }, employee: { orgId } },
        include: { employee: { select: { id: true, displayName: true, employeeCode: true } } },
        orderBy: { expiresOn: 'asc' },
        take: 100,
      }),
      prisma.employeeDocument.findMany({
        where: { orgId, expiresOn: { gte: new Date(), lte: cutoff } },
        include: { employee: { select: { id: true, displayName: true, employeeCode: true } } },
        orderBy: { expiresOn: 'asc' },
        take: 100,
      }),
    ]);

    res.json({
      certifications: certs.map(c => ({
        id: c.id,
        kind: 'CERTIFICATION',
        name: c.name,
        expiresOn: c.expiresOn,
        employee: c.employee,
      })),
      documents: docs.map(d => ({
        id: d.id,
        kind: 'DOCUMENT',
        name: d.name,
        type: d.type,
        expiresOn: d.expiresOn,
        employee: d.employee,
      })),
    });
  } catch (err) {
    next(err);
  }
}
