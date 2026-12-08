import { prisma } from './prisma';
import { AuthRequest } from '../middleware/authenticate';
import { isOrgWide } from '../middleware/requireAccess';
import { getPermCtx } from './permissions';

/**
 * Who may act on someone else's leave / attendance request.
 *
 *   Team Member → their Team Lead → Manager → … (Employee.managerId)
 *
 * Anyone above the requester in the reporting chain may approve, and so may
 * an org-wide approver (HR Manager, Admin — the given permission at ALL
 * scope). Nobody approves their own request.
 */
export async function approverAccess(req: AuthRequest, targetUserId: string, permissionKey: string) {
  const ctx = await getPermCtx(req.user!);
  const self = targetUserId === req.user!.id;
  const above = ctx.reportUserIds.includes(targetUserId);
  const orgWide = await isOrgWide(req, permissionKey);
  return { self, above, orgWide, canDecide: !self && (above || orgWide), canView: self || above || orgWide };
}

/** The users the caller may see requests for: everyone below them (team) or the whole org. */
export async function teamUserIds(req: AuthRequest): Promise<string[]> {
  return (await getPermCtx(req.user!)).reportUserIds;
}

/** The requester's reporting manager, when that manager has an active login. */
export async function reportingManager(orgId: string, userId: string) {
  const emp = await prisma.employee.findFirst({
    where: { orgId, userId },
    select: { manager: { select: { id: true, displayName: true, user: { select: { id: true, name: true, email: true, isActive: true } } } } },
  });
  const u = emp?.manager?.user;
  if (!u || !u.isActive) return null;
  return { userId: u.id, name: emp!.manager!.displayName || u.name, email: u.email };
}

/** Org-wide approvers for a permission (HR Manager, Admin…) — the fallback when someone has no manager. */
export async function orgWideApprovers(orgId: string, permissionKey: string) {
  return prisma.user.findMany({
    where: {
      orgId, isActive: true,
      OR: [
        { role: 'SUPER_ADMIN' },
        { roleRef: { permissions: { some: { permissionKey, scope: 'ALL' } } } },
      ],
    },
    select: { id: true, name: true, email: true },
  });
}

export interface LeaveApproverOption { userId: string; name: string; designation: string | null; relation: string }

/**
 * The people an employee can send a leave request to, in this order:
 * reporting manager (the default), team lead of each of their teams,
 * department head, manager's manager, then HR / admins. Only active logins,
 * never the employee themself; someone in two roles appears once.
 */
export async function leaveApproverOptions(orgId: string, userId: string): Promise<LeaveApproverOption[]> {
  const person = { userId: true, displayName: true, designation: true, user: { select: { isActive: true } } } as const;
  const emp = await prisma.employee.findFirst({
    where: { orgId, userId },
    select: {
      id: true,
      manager: { select: { ...person, manager: { select: person } } },
      department: { select: { name: true, head: { select: person } } },
    },
  });
  const out = new Map<string, LeaveApproverOption>();
  const add = (p: { userId: string | null; displayName: string; designation: string | null; user: { isActive: boolean } | null } | null | undefined, relation: string) => {
    if (!p?.userId || !p.user?.isActive || p.userId === userId) return;
    const had = out.get(p.userId);
    if (had) { if (!had.relation.includes(relation)) had.relation += ` · ${relation}`; return; }
    out.set(p.userId, { userId: p.userId, name: p.displayName, designation: p.designation ?? null, relation });
  };

  if (emp) {
    add(emp.manager, 'Reporting manager');
    const teams = await prisma.team.findMany({
      where: { orgId, isActive: true, members: { some: { employeeId: emp.id } }, leadId: { not: null } },
      select: { name: true, lead: { select: person } }, orderBy: { name: 'asc' },
    });
    for (const t of teams) add(t.lead, `Team lead, ${t.name}`);
    add(emp.department?.head, `Head of ${emp.department?.name}`);
    add(emp.manager?.manager, "Manager's manager");
  }

  const hr = await prisma.user.findMany({
    where: {
      orgId, isActive: true, id: { not: userId },
      OR: [{ role: 'SUPER_ADMIN' }, { roleRef: { permissions: { some: { permissionKey: 'hr.leave.update', scope: 'ALL' } } } }],
    },
    select: { id: true, name: true, role: true, roleRef: { select: { key: true, name: true } }, employee: { select: { displayName: true, designation: true } } },
    orderBy: { name: 'asc' },
  });
  // Only HR roles and admins are offered by name. Other managers who happen to
  // hold org-wide leave rights (e.g. an IT Manager) can still approve, but an
  // employee wouldn't send their leave to them.
  const isHr = (u: typeof hr[number]) => u.roleRef?.key === 'HR_MANAGER' || /\bHR\b|human resources/i.test(u.roleRef?.name ?? '');
  const offered = hr.filter(u => u.role === 'SUPER_ADMIN' || isHr(u));
  // HR first, then admins.
  offered.sort((a, b) => Number(a.role === 'SUPER_ADMIN') - Number(b.role === 'SUPER_ADMIN'));
  for (const u of offered) {
    add({ userId: u.id, displayName: u.employee?.displayName || u.name, designation: u.employee?.designation ?? null, user: { isActive: true } },
      u.role === 'SUPER_ADMIN' ? 'Admin' : (u.roleRef?.name || 'HR'));
  }
  return [...out.values()];
}
