/**
 * Attendance alerts: late-arrival warnings at check-in, and the people told
 * about an early check-out.
 *
 * Both are switched on per policy group in HR Settings → Attendance Policies:
 *
 *   Late warnings     Every "Late" arrival in a calendar month is a warning
 *                     (1 of N, 2 of N …). The day itself is cut once the
 *                     person goes past the limit: the register's computeDays()
 *                     turns that late day into a half day (or absent, as HR
 *                     chose). This module only tells the employee at check-in.
 *                     Their manager, team lead(s) and HR are told too once the
 *                     limit is crossed.
 *   Early check-out   Leaving more than N minutes before the shift ends needs
 *                     a reason (enforced in attendance.controller.ts checkOut).
 *                     The reason goes to the reporting manager, team lead(s)
 *                     and HR.
 */
import { prisma } from './prisma';
import { createNotification } from '../modules/notifications/notifications.controller';
import { computeDays, policyForUser, utcDate } from './attendanceRegister';
import { arrivalFor, type Policy } from './attendanceEngine';

const DAY = 86_400_000;

export interface Recipient { userId: string; relation: string }

/**
 * Who hears about an employee's attendance exceptions: their reporting
 * manager, the lead of each team they belong to, and HR. Super Admins are
 * used instead when the organisation has no HR role holder. Active logins only,
 * never the employee themself, and each person appears once.
 */
export async function attendanceAlertRecipients(orgId: string, userId: string): Promise<Recipient[]> {
  const out = new Map<string, Recipient>();
  const add = (id: string | null | undefined, relation: string) => {
    if (!id || id === userId) return;
    const had = out.get(id);
    if (had) { if (!had.relation.includes(relation)) had.relation += ` · ${relation}`; return; }
    out.set(id, { userId: id, relation });
  };
  const emp = await prisma.employee.findFirst({
    where: { orgId, userId },
    select: { id: true, manager: { select: { userId: true, user: { select: { isActive: true } } } } },
  });
  if (emp?.manager?.user?.isActive) add(emp.manager.userId, 'Reporting manager');
  if (emp) {
    const teams = await prisma.team.findMany({
      where: { orgId, isActive: true, members: { some: { employeeId: emp.id } }, leadId: { not: null } },
      select: { lead: { select: { userId: true, user: { select: { isActive: true } } } } },
    });
    for (const t of teams) if (t.lead?.user?.isActive) add(t.lead.userId, 'Team lead');
  }
  const hr = await prisma.user.findMany({
    where: {
      orgId, isActive: true,
      OR: [{ roleRef: { is: { key: 'HR_MANAGER' } } }, { roleRef: { is: { name: { contains: 'HR', mode: 'insensitive' } } } }],
    },
    select: { id: true },
  });
  if (hr.length) hr.forEach(u => add(u.id, 'HR'));
  else {
    const admins = await prisma.user.findMany({ where: { orgId, isActive: true, role: 'SUPER_ADMIN' }, select: { id: true } });
    admins.forEach(u => add(u.id, 'Admin'));
  }
  return [...out.values()];
}

/** "1h 20m" / "45m". */
export function fmtMinutes(min: number): string {
  const h = Math.floor(min / 60), m = min % 60;
  return h ? `${h}h${m ? ` ${m}m` : ''}` : `${m}m`;
}

/** "16:30" in the policy's time zone. */
export function localClock(at: Date, tz: string): string {
  try { return new Intl.DateTimeFormat('en-GB', { timeZone: tz || 'UTC', hour: '2-digit', minute: '2-digit', hour12: false }).format(at); }
  catch { return at.toISOString().slice(11, 16); }
}

export interface LateWarning { number: number; limit: number; converted: boolean; lateMinutes: number; action: string }

/** Whether the day is a weekly off or a mandatory holiday for this person (nothing to warn about). */
async function isOffDay(orgId: string, policy: Policy, date: Date, locationId: string | null) {
  if (policy.weeklyOffs.includes(date.getUTCDay())) return true;
  const hol = await prisma.holiday.findMany({ where: { orgId, date, isOptional: false }, select: { locationIds: true } });
  return hol.some(h => h.locationIds.length === 0 || (!!locationId && h.locationIds.includes(locationId)));
}

/**
 * Called right after a check-in. When the group uses late warnings and this
 * is the day's first, late (band "Late") arrival, works out which warning it
 * is this month and tells the employee. Past the limit, it also tells their
 * manager, team lead(s) and HR. Returns the warning for the check-in response, or
 * null. Never throws: a failed notice must not fail the check-in.
 */
export async function lateWarningOnCheckIn(orgId: string, userId: string, date: Date, at: Date): Promise<LateWarning | null> {
  try {
    const { policy, locationId } = await policyForUser(orgId, userId);
    if (!policy.lateWarningEnabled) return null;
    const earlier = await prisma.attendanceRecord.count({ where: { orgId, userId, date, checkInAt: { lt: at } } });
    if (earlier > 0) return null; // only the day's first arrival can be late
    const onLeave = await prisma.leaveRequest.count({ where: { orgId, userId, status: 'APPROVED', startDate: { lte: date }, endDate: { gte: date } } });
    if (onLeave > 0) return null; // a half-day leave moves the start time; leave it to the register
    if (await isOffDay(orgId, policy, date, locationId)) return null;
    const arrival = arrivalFor(policy, at);
    if (!arrival.lateMinutes || arrival.band !== 'LATE') return null;

    const monthStart = utcDate(date.getUTCFullYear(), date.getUTCMonth(), 1);
    let prior = 0;
    if (date.getTime() > monthStart.getTime()) {
      const { days } = await computeDays(orgId, userId, monthStart, new Date(date.getTime() - DAY));
      prior = days.filter((d: any) => d.lateWarning).length;
    }
    const limit = Math.max(1, policy.lateWarningLimit ?? 3);
    const action = policy.lateWarningAction === 'ABSENT' ? 'ABSENT' : 'HALF_DAY';
    const w: LateWarning = { number: prior + 1, limit, converted: prior + 1 > limit, lateMinutes: arrival.lateMinutes, action };
    const cut = action === 'ABSENT' ? 'absent (no pay for the day)' : 'a half day';

    const person = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
    const name = person?.name ?? 'An employee';
    const when = localClock(at, policy.timezone);
    await createNotification({
      orgId, userId, type: 'ATTENDANCE_LATE_WARNING',
      title: w.converted ? `Late limit crossed: today counts as ${action === 'ABSENT' ? 'absent' : 'a half day'}` : `Late arrival warning ${w.number} of ${limit}`,
      body: w.converted
        ? `You checked in at ${when}, ${fmtMinutes(w.lateMinutes)} late. This is late arrival ${w.number} this month and only ${limit} warning${limit === 1 ? ' is' : 's are'} allowed, so today counts as ${cut}.`
        : `You checked in at ${when}, ${fmtMinutes(w.lateMinutes)} late. ${w.number === limit ? 'This is your last warning this month — the next late arrival counts as ' + cut + '.' : `${limit - w.number} warning${limit - w.number === 1 ? '' : 's'} left this month.`}`,
      entityType: 'ATTENDANCE_RECORD',
    }).catch(() => {});
    if (w.converted) {
      for (const r of await attendanceAlertRecipients(orgId, userId)) {
        await createNotification({
          orgId, userId: r.userId, type: 'ATTENDANCE_LATE_WARNING',
          title: `${name} crossed the late-arrival limit`,
          body: `Checked in at ${when}, ${fmtMinutes(w.lateMinutes)} late: late arrival ${w.number} this month (limit ${limit}). Today counts as ${cut}.`,
          entityType: 'ATTENDANCE_RECORD',
        }).catch(() => {});
      }
    }
    return w;
  } catch {
    return null;
  }
}
