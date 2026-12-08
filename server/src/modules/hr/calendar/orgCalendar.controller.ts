import { Response, NextFunction } from 'express';
import { z } from 'zod';
import { EmploymentStatus } from '@prisma/client';
import { prisma } from '../../../utils/prisma';
import { AuthRequest } from '../../../middleware/authenticate';
import { AppError } from '../../../middleware/errorHandler';
import { isOrgWide } from '../../../middleware/requireAccess';
import { getPermCtx } from '../../../utils/permissions';
import { isMissingTable } from '../../../utils/designationLadder';
import { createNotification } from '../../notifications/notifications.controller';
import { logAction } from '../../../utils/auditLog';

/**
 * The organization calendar.
 *
 * HR puts company events on it (town halls, trainings, celebrations,
 * deadlines), each for everyone or only some departments / locations.
 * The feed merges, for a date range:
 *   - holidays (the same table attendance and payroll read),
 *   - company events the caller is in the audience of,
 *   - approved leave of people the caller works with,
 *   - work anniversaries,
 *   - birthdays — org-wide HR only, because date of birth is a masked field.
 *
 * Who sees whose leave: yourself; everyone below you in the reporting chain;
 * your own manager and your department colleagues (as "On leave", without
 * the leave type); org-wide roles see everyone with the type.
 */

const NOT_MIGRATED = 'The organization calendar is not set up on this database yet (migration pending).';

function guard(fn: (req: AuthRequest, res: Response) => Promise<unknown>) {
  return (req: AuthRequest, res: Response, next: NextFunction) =>
    fn(req, res).catch(err => next(isMissingTable(err) ? new AppError(503, NOT_MIGRATED) : err));
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const dateKey = (d: Date) => d.toISOString().slice(0, 10);
const toDate = (s: string) => new Date(`${s}T00:00:00Z`);
const DAY = 86_400_000;
const MAX_RANGE_DAYS = 120;
const CURRENT_STAFF: EmploymentStatus[] = ['ACTIVE', 'PROBATION', 'ON_LEAVE', 'NOTICE_PERIOD'];

export type FeedKind = 'HOLIDAY' | 'EVENT' | 'LEAVE' | 'BIRTHDAY' | 'ANNIVERSARY';

export interface FeedItem {
  id: string;
  kind: FeedKind;
  title: string;
  start: string; // YYYY-MM-DD
  end: string;   // YYYY-MM-DD, inclusive
  allDay: boolean;
  startTime?: string | null;
  endTime?: string | null;
  category?: string;
  subtitle?: string | null;
  employeeId?: string;
}

async function me(req: AuthRequest) {
  return prisma.employee.findFirst({
    where: { orgId: req.user!.orgId, userId: req.user!.id },
    select: { id: true, departmentId: true, locationId: true, managerId: true },
  });
}

/** Events the caller is in the audience of (org-wide managers see all). */
function audienceFilter(all: boolean, emp: { departmentId: string | null; locationId: string | null } | null) {
  if (all) return {};
  const dept = emp?.departmentId;
  const loc = emp?.locationId;
  return {
    AND: [
      { OR: [{ departmentIds: { isEmpty: true } }, ...(dept ? [{ departmentIds: { has: dept } }] : [])] },
      { OR: [{ locationIds: { isEmpty: true } }, ...(loc ? [{ locationIds: { has: loc } }] : [])] },
    ],
  };
}

/** Every date in [from, to] whose month/day matches `d`, as YYYY-MM-DD (Feb 29 → Feb 28 off leap years). */
function recurrencesIn(d: Date, from: Date, to: Date): Date[] {
  const out: Date[] = [];
  for (let y = from.getUTCFullYear(); y <= to.getUTCFullYear(); y++) {
    let m = d.getUTCMonth();
    let day = d.getUTCDate();
    if (m === 1 && day === 29 && new Date(Date.UTC(y, 1, 29)).getUTCMonth() !== 1) day = 28;
    const occ = new Date(Date.UTC(y, m, day));
    if (occ >= from && occ <= to) out.push(occ);
  }
  return out;
}

// ─── Feed ────────────────────────────────────────────────────────────────────

/** GET /api/hr/calendar?from=YYYY-MM-DD&to=YYYY-MM-DD */
export const feed = guard(async (req, res) => {
  const { from: f, to: t } = req.query as Record<string, string>;
  if (!DATE.test(f ?? '') || !DATE.test(t ?? '')) throw new AppError(400, 'from and to must be YYYY-MM-DD');
  const from = toDate(f);
  const to = toDate(t);
  if (to < from) throw new AppError(400, "'to' is before 'from'");
  if ((to.getTime() - from.getTime()) / DAY > MAX_RANGE_DAYS) throw new AppError(400, `Ask for at most ${MAX_RANGE_DAYS} days at a time`);

  const orgId = req.user!.orgId;
  const [emp, ctx, manageEvents, manageHolidays, leaveAll, employeeAll] = await Promise.all([
    me(req),
    getPermCtx(req.user!),
    isOrgWide(req, 'hr.calendar.update'),
    isOrgWide(req, 'hr.attendance.update'),
    isOrgWide(req, 'hr.leave.read'),
    isOrgWide(req, 'hr.employee.read'),
  ]);
  const seeAllEvents = await isOrgWide(req, 'hr.calendar.read');

  const items: FeedItem[] = [];

  // Holidays — people only see their own location's, HR sees all.
  const holidays = await prisma.holiday.findMany({ where: { orgId, date: { gte: from, lte: to } }, orderBy: { date: 'asc' } });
  for (const h of holidays) {
    const forMe = h.locationIds.length === 0 || (emp?.locationId && h.locationIds.includes(emp.locationId));
    if (!forMe && !manageHolidays) continue;
    items.push({
      id: h.id, kind: 'HOLIDAY', title: h.name, start: dateKey(h.date), end: dateKey(h.date), allDay: true,
      subtitle: [h.isOptional ? 'Optional holiday' : null, h.locationIds.length ? (forMe ? 'Your location' : 'Other locations only') : null].filter(Boolean).join(' · ') || null,
    });
  }

  // Company events overlapping the range.
  const events = await prisma.orgEvent.findMany({
    where: { orgId, startDate: { lte: to }, endDate: { gte: from }, ...audienceFilter(seeAllEvents, emp) },
    orderBy: [{ startDate: 'asc' }, { startTime: 'asc' }],
  });
  for (const e of events) {
    items.push({
      id: e.id, kind: 'EVENT', title: e.title, start: dateKey(e.startDate), end: dateKey(e.endDate),
      allDay: e.allDay, startTime: e.startTime, endTime: e.endTime, category: e.category, subtitle: e.venue,
    });
  }

  // Approved leave of the people I work with.
  const leaves = await prisma.leaveRequest.findMany({
    where: { orgId, status: 'APPROVED', startDate: { lte: to }, endDate: { gte: from } },
    select: { id: true, userId: true, startDate: true, endDate: true, halfDay: true, halfDayPeriod: true, leaveType: { select: { name: true } } },
  });
  if (leaves.length) {
    const emps = await prisma.employee.findMany({
      where: { orgId, userId: { in: [...new Set(leaves.map(l => l.userId))] } },
      select: { id: true, userId: true, displayName: true, departmentId: true },
    });
    const byUser = new Map(emps.map(x => [x.userId!, x]));
    const below = new Set(ctx.reportEmployeeIds);
    for (const l of leaves) {
      const who = byUser.get(l.userId);
      const isMe = l.userId === req.user!.id;
      const isBelow = !!who && below.has(who.id);
      const isMyManager = !!who && who.id === emp?.managerId;
      const sameDept = !!who && !!emp?.departmentId && who.departmentId === emp.departmentId;
      if (!(leaveAll || isMe || isBelow || isMyManager || sameDept)) continue;
      const detailed = leaveAll || isMe || isBelow;
      const half = l.halfDay ? ` (half day${l.halfDayPeriod ? ' ' + l.halfDayPeriod : ''})` : '';
      items.push({
        id: l.id, kind: 'LEAVE',
        title: `${isMe ? 'You' : who?.displayName ?? 'Someone'} — ${detailed ? l.leaveType.name : 'On leave'}${half}`,
        start: dateKey(l.startDate), end: dateKey(l.endDate), allDay: true, employeeId: who?.id,
      });
    }
  }

  // Work anniversaries (everyone) and birthdays (org-wide HR only).
  const people = await prisma.employee.findMany({
    where: { orgId, employmentStatus: { in: CURRENT_STAFF } },
    select: { id: true, displayName: true, joiningDate: true, dateOfBirth: employeeAll },
  });
  for (const p of people) {
    for (const occ of recurrencesIn(p.joiningDate, from, to)) {
      const years = occ.getUTCFullYear() - p.joiningDate.getUTCFullYear();
      if (years < 1) continue;
      items.push({ id: `ann-${p.id}-${occ.getUTCFullYear()}`, kind: 'ANNIVERSARY', title: `${p.displayName} — ${years} year${years > 1 ? 's' : ''} at work`, start: dateKey(occ), end: dateKey(occ), allDay: true, employeeId: p.id });
    }
    if (employeeAll && (p as any).dateOfBirth) {
      for (const occ of recurrencesIn((p as any).dateOfBirth, from, to)) {
        items.push({ id: `bday-${p.id}-${occ.getUTCFullYear()}`, kind: 'BIRTHDAY', title: `${p.displayName}'s birthday`, start: dateKey(occ), end: dateKey(occ), allDay: true, employeeId: p.id });
      }
    }
  }

  items.sort((a, b) => a.start.localeCompare(b.start) || (a.startTime ?? '').localeCompare(b.startTime ?? ''));
  res.json({ from: f, to: t, items, canManageEvents: manageEvents, canManageHolidays: manageHolidays, showsBirthdays: employeeAll });
});

// ─── Events ──────────────────────────────────────────────────────────────────

const EventSchema = z.object({
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().max(4000).nullish(),
  category: z.enum(['COMPANY', 'MEETING', 'TRAINING', 'CELEBRATION', 'DEADLINE', 'OTHER']).default('COMPANY'),
  startDate: z.string().regex(DATE),
  endDate: z.string().regex(DATE).nullish(),
  allDay: z.boolean().default(true),
  startTime: z.string().regex(TIME, 'Time must be HH:MM').nullish(),
  endTime: z.string().regex(TIME, 'Time must be HH:MM').nullish(),
  venue: z.string().trim().max(200).nullish(),
  departmentIds: z.array(z.string()).max(100).default([]),
  locationIds: z.array(z.string()).max(100).default([]),
  /** Send an in-app notification to everyone in the audience. */
  notify: z.boolean().default(false),
});

async function validated(req: AuthRequest) {
  const b = EventSchema.parse(req.body);
  const orgId = req.user!.orgId;
  const endDate = b.endDate || b.startDate;
  if (endDate < b.startDate) throw new AppError(400, 'The end date is before the start date');
  if ((toDate(endDate).getTime() - toDate(b.startDate).getTime()) / DAY > 31) throw new AppError(400, 'An event can last at most 31 days');
  let startTime: string | null = null;
  let endTime: string | null = null;
  if (!b.allDay) {
    if (!b.startTime) throw new AppError(400, 'Give a start time, or mark the event as all-day');
    startTime = b.startTime;
    endTime = b.endTime ?? null;
    if (endTime && endDate === b.startDate && endTime <= startTime) throw new AppError(400, 'The end time must be after the start time');
  }
  const departmentIds = [...new Set(b.departmentIds)];
  const locationIds = [...new Set(b.locationIds)];
  if (departmentIds.length && (await prisma.department.count({ where: { orgId, id: { in: departmentIds } } })) !== departmentIds.length)
    throw new AppError(400, 'One of the departments does not exist');
  if (locationIds.length && (await prisma.location.count({ where: { orgId, id: { in: locationIds } } })) !== locationIds.length)
    throw new AppError(400, 'One of the locations does not exist');
  return {
    notify: b.notify,
    data: {
      title: b.title, description: b.description || null, category: b.category,
      startDate: toDate(b.startDate), endDate: toDate(endDate),
      allDay: b.allDay, startTime, endTime, venue: b.venue || null, departmentIds, locationIds,
    },
  };
}

const shape = (e: any) => e && { ...e, startDate: dateKey(e.startDate), endDate: dateKey(e.endDate) };

/** Tell everyone in the event's audience (capped, so a typo can't spam 10k people). */
async function notifyAudience(req: AuthRequest, e: { id: string; title: string; startDate: Date; departmentIds: string[]; locationIds: string[] }, verb: 'added' | 'updated') {
  const orgId = req.user!.orgId;
  const recipients = await prisma.employee.findMany({
    where: {
      orgId, userId: { not: null }, employmentStatus: { in: CURRENT_STAFF },
      ...(e.departmentIds.length ? { departmentId: { in: e.departmentIds } } : {}),
      ...(e.locationIds.length ? { locationId: { in: e.locationIds } } : {}),
    },
    select: { userId: true },
    take: 1000,
  });
  const when = dateKey(e.startDate);
  let sent = 0;
  for (const r of recipients) {
    if (!r.userId || r.userId === req.user!.id) continue;
    await createNotification({
      orgId, userId: r.userId, type: 'ORG_EVENT',
      title: `${verb === 'added' ? 'New on the calendar' : 'Calendar updated'}: ${e.title}`,
      body: `On ${when}. Open Calendar for details.`,
      entityType: 'ORG_EVENT', entityId: e.id,
    }).then(() => sent++).catch(() => {});
  }
  return sent;
}

/** GET /api/hr/calendar/events/:id */
export const getEvent = guard(async (req, res) => {
  const e = await prisma.orgEvent.findFirst({ where: { id: req.params.id, orgId: req.user!.orgId } });
  if (!e) throw new AppError(404, 'Event not found');
  if (!(await isOrgWide(req, 'hr.calendar.read'))) {
    const emp = await me(req);
    const inDept = e.departmentIds.length === 0 || (!!emp?.departmentId && e.departmentIds.includes(emp.departmentId));
    const inLoc = e.locationIds.length === 0 || (!!emp?.locationId && e.locationIds.includes(emp.locationId));
    if (!inDept || !inLoc) throw new AppError(404, 'Event not found');
  }
  const [creator, departments, locations] = await Promise.all([
    prisma.user.findFirst({ where: { id: e.createdBy, orgId: req.user!.orgId }, select: { name: true } }),
    e.departmentIds.length ? prisma.department.findMany({ where: { id: { in: e.departmentIds } }, select: { id: true, name: true } }) : [],
    e.locationIds.length ? prisma.location.findMany({ where: { id: { in: e.locationIds } }, select: { id: true, name: true } }) : [],
  ]);
  res.json({ ...shape(e), createdByName: creator?.name ?? null, departments, locations, canManage: await isOrgWide(req, 'hr.calendar.update') });
});

/** POST /api/hr/calendar/events */
export const createEvent = guard(async (req, res) => {
  const { data, notify } = await validated(req);
  const e = await prisma.orgEvent.create({ data: { ...data, orgId: req.user!.orgId, createdBy: req.user!.id } });
  logAction(req.user!.id, 'CREATE', 'OrgEvent', e.id, { title: e.title });
  const notified = notify ? await notifyAudience(req, e, 'added') : 0;
  res.status(201).json({ ...shape(e), notified });
});

/** PUT /api/hr/calendar/events/:id */
export const updateEvent = guard(async (req, res) => {
  const existing = await prisma.orgEvent.findFirst({ where: { id: req.params.id, orgId: req.user!.orgId }, select: { id: true } });
  if (!existing) throw new AppError(404, 'Event not found');
  const { data, notify } = await validated(req);
  const e = await prisma.orgEvent.update({ where: { id: existing.id }, data });
  logAction(req.user!.id, 'UPDATE', 'OrgEvent', e.id, { title: e.title });
  const notified = notify ? await notifyAudience(req, e, 'updated') : 0;
  res.json({ ...shape(e), notified });
});

/** DELETE /api/hr/calendar/events/:id */
export const deleteEvent = guard(async (req, res) => {
  const e = await prisma.orgEvent.findFirst({ where: { id: req.params.id, orgId: req.user!.orgId }, select: { id: true, title: true } });
  if (!e) throw new AppError(404, 'Event not found');
  await prisma.orgEvent.delete({ where: { id: e.id } });
  logAction(req.user!.id, 'DELETE', 'OrgEvent', e.id, { title: e.title });
  res.json({ ok: true });
});
