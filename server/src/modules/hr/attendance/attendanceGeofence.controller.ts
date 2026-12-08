import { Response, NextFunction } from 'express';
import { z } from 'zod';
import { prisma } from '../../../utils/prisma';
import { AuthRequest } from '../../../middleware/authenticate';
import { AppError } from '../../../middleware/errorHandler';
import { logAction } from '../../../utils/auditLog';
import { verifyAgainstOffices, distanceFromOffice } from '../../../utils/attendanceVerification';
import { recordTransition, lastGeofenceEvent, isUsableAccuracy, type GeofenceEventType } from '../../../utils/attendanceGeofenceEvents';
import { locationTrackingEnabled } from '../../../utils/attendanceAutoCheckout';
import { getOrCreateAttendancePolicy } from '../../../utils/faceVerification';
import { geocode } from '../../../utils/geocoding';
import { isOrgWide } from '../../../middleware/requireAccess';
import { getPermCtx } from '../../../utils/permissions';
import { todayIn, orgTimezone, parseDateOnly } from '../../../utils/attendanceRegister';
import { sumWorkedMinutes, isInsideOffice } from '../../../utils/attendanceVerification';

/**
 * Geofence endpoints that sit around the office boundaries:
 *
 *   GET  /hr/attendance/my-location            the caller's own position status
 *   POST /hr/attendance/my-location            evaluate a fresh GPS fix
 *   GET  /hr/attendance/office-locations/:id/events   entry/exit history
 *   GET  /hr/attendance/office-locations/presence     who is inside where
 *   GET  /hr/attendance/geocode                address search for the editor
 *
 * The employee's own endpoints are open to every staff role but only ever
 * return that person's data. The office-wide ones are manager-only, and are
 * scoped to the caller's organization — location history is not something a
 * manager from another tenant, or an ordinary employee, may read.
 */

// ─── Employee: am I at the office? ───────────────────────────────────────────

const MyLocationSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  accuracy: z.number().min(0).max(100000).optional(),
});

interface OfficeView {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  radiusMeters: number;
  allowedIps: string | null;
  geofenceType: string;
  polygon: unknown;
}

/**
 * The office the employee is *assigned* to.
 *
 * Employees carry a `locationId` (the HR "Location" concept — a site, a
 * branch). An office location can point at the same Location, which is what
 * makes it "the employee's office" — as opposed to any office they happen
 * to be standing in.
 */
async function assignedOffice(userId: string, orgId: string): Promise<{ id: string; name: string } | null> {
  const employee = await prisma.employee.findFirst({
    where: { orgId, userId },
    select: { locationId: true },
  });
  if (!employee?.locationId) return null;
  const office = await prisma.officeLocation.findFirst({
    where: { orgId, locationId: employee.locationId, isActive: true },
    select: { id: true, name: true },
    orderBy: { createdAt: 'asc' },
  });
  return office;
}

async function activeOffices(orgId: string): Promise<OfficeView[]> {
  return prisma.officeLocation.findMany({
    where: { orgId, isActive: true },
    select: {
      id: true, name: true, latitude: true, longitude: true, radiusMeters: true,
      allowedIps: true, geofenceType: true, polygon: true,
    },
  });
}

/**
 * GET /hr/attendance/my-location
 *
 * The last position the server has for this person, evaluated against the
 * org's office boundaries. No GPS is requested here — the browser asks for
 * that separately (see the POST below), so simply opening the page never
 * triggers a location permission prompt.
 */
export async function myLocation(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const userId = req.user!.id;

    const [offices, assigned, lastEvent, lastRecord] = await Promise.all([
      activeOffices(orgId),
      assignedOffice(userId, orgId),
      lastGeofenceEvent(orgId, userId),
      prisma.attendanceRecord.findFirst({
        where: { orgId, userId },
        orderBy: { updatedAt: 'desc' },
        select: { lastSeenLat: true, lastSeenLng: true, lastSeenInside: true, lastSeenAt: true, checkInAt: true, checkInLat: true, checkInLng: true },
      }),
    ]);

    const lat = lastRecord?.lastSeenLat ?? lastRecord?.checkInLat ?? null;
    const lng = lastRecord?.lastSeenLng ?? lastRecord?.checkInLng ?? null;
    const seenAt = lastRecord?.lastSeenAt ?? lastRecord?.checkInAt ?? null;

    let inside: boolean | null = null;
    let office: string | null = null;
    let distanceMeters: number | null = null;
    if (lat != null && lng != null && offices.length) {
      const geo = verifyAgainstOffices(offices, lat, lng, '');
      inside = geo.locationOk;
      office = geo.matchedLocationName;
      distanceMeters = geo.nearestDistanceMeters;
    }

    res.json({
      inside,
      office,
      distanceMeters,
      lat,
      lng,
      seenAt,
      /** True when the last fix is older than 5 minutes — treat it as history, not "now". */
      stale: seenAt ? Date.now() - new Date(seenAt).getTime() > 5 * 60_000 : true,
      assignedOffice: assigned,
      lastEvent: lastEvent
        ? { type: lastEvent.eventType as GeofenceEventType, at: lastEvent.at }
        : null,
      officeCount: offices.length,
    });
  } catch (err) { next(err); }
}

/**
 * POST /hr/attendance/my-location
 *
 * Evaluates a GPS fix the browser has just obtained and returns the verdict.
 * The server does the geometry — the client is never trusted to decide
 * whether somebody is inside an office, and the same code path is used by
 * check-in, so what the employee sees is what they will be judged by.
 */
export async function reportMyLocation(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const userId = req.user!.id;
    const { lat, lng, accuracy } = MyLocationSchema.parse(req.body);

    const [offices, policy, assigned] = await Promise.all([
      activeOffices(orgId),
      getOrCreateAttendancePolicy(orgId),
      assignedOffice(userId, orgId),
    ]);

    if (!offices.length) {
      res.json({
        inside: null, office: null, distanceMeters: null, lat, lng, accuracy: accuracy ?? null,
        seenAt: new Date(), stale: false, assignedOffice: assigned, lastEvent: null, officeCount: 0,
        message: 'This organisation has no office locations set up yet.',
      });
      return;
    }

    // A vague fix ("within 400 m of here") must not flip somebody's status.
    const usable = isUsableAccuracy(accuracy);
    const geo = usable ? verifyAgainstOffices(offices, lat, lng, '') : null;
    const inside = geo ? geo.locationOk : null;

    let lastEvent = await lastGeofenceEvent(orgId, userId);
    if (inside !== null && locationTrackingEnabled(policy)) {
      const recorded = await recordTransition({
        orgId, userId,
        officeLocationId: geo?.matchedLocationId ?? null,
        officeName: geo?.matchedLocationName ?? null,
        inside, lat, lng, accuracy: accuracy ?? null,
        source: 'STATUS_CHECK',
      });
      if (recorded) lastEvent = { eventType: recorded.eventType, at: recorded.at, seq: 0 };
    }

    res.json({
      inside,
      office: geo?.matchedLocationName ?? null,
      distanceMeters: geo?.nearestDistanceMeters ?? null,
      lat,
      lng,
      accuracy: accuracy ?? null,
      seenAt: new Date(),
      stale: false,
      /** False when the fix was too vague to decide anything. */
      usable,
      assignedOffice: assigned,
      lastEvent: lastEvent
        ? { type: lastEvent.eventType as GeofenceEventType, at: lastEvent.at }
        : null,
      officeCount: offices.length,
      message: usable
        ? null
        : 'Your GPS reading is not precise enough yet — move somewhere with a clearer signal.',
    });
  } catch (err) { next(err); }
}

// ─── Manager / team lead: the office's entry/exit history ───────────────────

/**
 * Who may look at movement history, and whose movements?
 *
 *   • HR and the Super Admin (attendance read org-wide) may review anybody
 *     in their organisation.
 *   • Anyone else — a team lead, or an IT / Sales manager — may review the
 *     people in their own team and the people who report to them, no more.
 *
 * Returns the user ids the caller is allowed to see, or null for "everybody
 * in the organisation".
 */
async function reviewScope(req: AuthRequest): Promise<string[] | null> {
  if (await isOrgWide(req, 'hr.attendance.read')) return null;
  const orgId = req.user!.orgId;
  const userId = req.user!.id;
  const { reportUserIds } = await getPermCtx(req.user!);

  const teams = await prisma.team.findMany({
    where: { orgId, lead: { userId } },
    select: { id: true },
  });
  const members = teams.length
    ? await prisma.teamMember.findMany({
        where: { teamId: { in: teams.map(t => t.id) } },
        select: { employee: { select: { userId: true } } },
      })
    : [];
  const ids = [...members.map(m => m.employee.userId), ...reportUserIds].filter((v): v is string => !!v && v !== userId);
  return [...new Set(ids)];
}

/**
 * GET /hr/attendance/office-locations/:id/events
 *
 * The boundary crossings recorded for one office. This is employee movement
 * history, so it is never open to anyone who has no legitimate attendance
 * reason to see it — see reviewScope() above.
 */
export async function officeEvents(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const office = await prisma.officeLocation.findFirst({
      where: { id: req.params.id, orgId },
      select: { id: true, name: true },
    });
    if (!office) throw new AppError(404, 'Office location not found');

    const scope = await reviewScope(req);
    if (scope && scope.length === 0) {
      throw new AppError(403, 'Only managers and team leads can review office entry and exit history.');
    }

    const limit = Math.min(Number(req.query.limit) || 50, 200);
    const events = await prisma.attendanceGeofenceEvent.findMany({
      where: {
        orgId,
        officeLocationId: office.id,
        ...(scope ? { userId: { in: scope } } : {}),
      },
      orderBy: { at: 'desc' },
      take: limit,
      select: {
        id: true, userId: true, eventType: true, at: true, lat: true, lng: true,
        accuracy: true, source: true, officeName: true,
        user: { select: { id: true, name: true, avatarUrl: true, department: true } },
      },
    });
    res.json({ office, events, total: events.length });
  } catch (err) { next(err); }
}

/**
 * GET /hr/attendance/office-locations/presence
 *
 * Who is reported inside which office right now, and who is outside.
 *
 * "Reported" is the important word: this is built from the last location
 * each employee sent, so it is only as fresh as the last heartbeat and is
 * empty for anyone who has not sent one. It is never a background tracker.
 */
export async function officePresence(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const policy = await getOrCreateAttendancePolicy(orgId);
    if (!policy.shareLiveLocation) {
      throw new AppError(403, 'Live location sharing is switched off for your organisation — enable it under HR Settings → Attendance.');
    }

    const [offices, sessions] = await Promise.all([
      activeOffices(orgId),
      prisma.attendanceRecord.findMany({
        where: { orgId, checkInAt: { not: null } },
        orderBy: { checkInAt: 'desc' },
        select: {
          id: true, userId: true, lastSeenAt: true, lastSeenLat: true, lastSeenLng: true,
          lastSeenInside: true, checkInAt: true, checkInLat: true, checkInLng: true,
          user: { select: { id: true, name: true, avatarUrl: true, department: true } },
        },
      }),
    ]);

    // One row per employee: their most recent session.
    const latest = new Map<string, (typeof sessions)[number]>();
    for (const s of sessions) if (!latest.has(s.userId)) latest.set(s.userId, s);

    const scope = await reviewScope(req);
    if (scope && scope.length === 0) {
      throw new AppError(403, 'Only managers and team leads can see who is inside an office.');
    }
    const visible = [...latest.values()].filter(s => !scope || scope.includes(s.userId));

    const now = Date.now();
    const STALE_MS = 3 * 60_000;
    const people = visible.map(s => {
      const lat = s.lastSeenLat ?? s.checkInLat;
      const lng = s.lastSeenLng ?? s.checkInLng;
      const seenAt = s.lastSeenAt ?? s.checkInAt;
      const stale = seenAt ? now - new Date(seenAt).getTime() > STALE_MS : true;
      let insideOffice: string | null = null;
      let distanceMeters: number | null = null;
      if (lat != null && lng != null && offices.length) {
        let best: { d: number; name: string } | null = null;
        for (const o of offices) {
          const d = distanceFromOffice(o, { lat, lng });
          if (!best || d < best.d) best = { d, name: o.name };
        }
        if (best) distanceMeters = Math.round(best.d);
        // distanceFromOffice() is centre distance for a circle (only a polygon
        // reports 0 inside), so ask isInsideOffice() which office holds the point.
        insideOffice = offices.find(o => isInsideOffice(o, { lat, lng }))?.name ?? null;
        if (insideOffice) distanceMeters = 0;
      }
      return {
        user: s.user,
        lat, lng,
        seenAt,
        stale,
        inside: s.lastSeenInside ?? null,
        insideOffice,
        distanceMeters,
      };
    });

    const byOffice = offices.map(o => ({
      id: o.id,
      name: o.name,
      geofenceType: o.geofenceType,
      inside: people.filter(p => p.insideOffice === o.name).length,
    }));

    res.json({
      generatedAt: new Date(),
      offices: byOffice,
      people,
      insideCount: people.filter(p => p.insideOffice).length,
      outsideCount: people.filter(p => !p.stale && !p.insideOffice && p.lat != null).length,
      staleCount: people.filter(p => p.stale).length,
    });
  } catch (err) { next(err); }
}

// ─── Address search for the map editor ──────────────────────────────────────

/**
 * GET /hr/attendance/geocode?q=…
 *
 * Looks an address up so the admin can start the map somewhere useful
 * instead of hunting for their own building. Best-effort by design: an
 * unreachable service returns an empty list, and the editor still works by
 * clicking points on the map.
 */
export async function searchAddress(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const q = (typeof req.query.q === 'string' ? req.query.q : '').trim();
    if (q.length < 3) throw new AppError(400, 'Type at least three characters to search.');
    const results = await geocode(q);
    res.json({ query: q, results });
  } catch (err) { next(err); }
}

// ─── Office attendance map (HR / admin / managers) ──────────────────────────

type OfficeMapStatus = 'PRESENT' | 'ELSEWHERE' | 'ON_LEAVE' | 'ABSENT';

/**
 * GET /hr/attendance/office-map?officeId=<id|all>&date=YYYY-MM-DD
 *
 * Who was at an office on a day, for the attendance map:
 *   - people assigned to the office (their HR location is the office's location),
 *   - plus anyone whose check-in point fell inside it (visiting from another office).
 * Each person is PRESENT (checked in at this office, or checked in with no
 * location recorded), ELSEWHERE (checked in somewhere else), ON_LEAVE (approved
 * leave that day) or ABSENT (none of those). People who checked in carry the
 * point where they last checked in, so they can be drawn on the map.
 *
 * Uses the check-in position every check-in already records, so it works
 * whether or not live location sharing is switched on. HR and admins see
 * everyone; a manager or team lead sees the people below them.
 */
export async function officeMap(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    let only: string[] | null = null;
    if (!(await isOrgWide(req, 'hr.attendance.read'))) {
      only = (await getPermCtx(req.user!)).reportUserIds;
      if (only.length === 0) throw new AppError(403, 'Only HR, admins and managers with a team can see the office map');
    }

    const q = req.query as Record<string, string>;
    const date = q.date && /^\d{4}-\d{2}-\d{2}$/.test(q.date) ? parseDateOnly(q.date) : todayIn(await orgTimezone(orgId));

    const offices = await prisma.officeLocation.findMany({
      where: { orgId, isActive: true },
      select: {
        id: true, name: true, latitude: true, longitude: true, radiusMeters: true, allowedIps: true,
        geofenceType: true, polygon: true, locationId: true, location: { select: { name: true } },
      },
      orderBy: { name: 'asc' },
    });
    const selected = q.officeId && q.officeId !== 'all' ? offices.find(o => o.id === q.officeId) : null;
    if (q.officeId && q.officeId !== 'all' && !selected) throw new AppError(404, 'Office not found');

    // Everyone with a login who could be on the map.
    const employees = await prisma.employee.findMany({
      where: {
        orgId, userId: { not: null, ...(only ? { in: only } : {}) },
        user: { isActive: true },
        employmentStatus: { not: 'EXITED' },
      },
      select: {
        id: true, userId: true, displayName: true, employeeCode: true, designation: true, workEmail: true, phone: true,
        photoUrl: true, locationId: true,
        department: { select: { name: true } },
        user: { select: { email: true, avatarUrl: true } },
      },
      orderBy: { displayName: 'asc' },
    });
    const userIds = employees.map(e => e.userId!);

    const [records, leaves] = await Promise.all([
      prisma.attendanceRecord.findMany({
        where: { orgId, date, userId: { in: userIds } },
        orderBy: { checkInAt: 'asc' },
        select: {
          userId: true, checkInAt: true, checkOutAt: true, checkInLat: true, checkInLng: true,
          lastSeenAt: true, lastSeenLat: true, lastSeenLng: true,
        },
      }),
      prisma.leaveRequest.findMany({
        where: { orgId, status: 'APPROVED', userId: { in: userIds }, startDate: { lte: date }, endDate: { gte: date } },
        select: { userId: true, halfDay: true, leaveType: { select: { name: true } } },
      }),
    ]);
    const sessionsBy = new Map<string, typeof records>();
    for (const r of records) { const l = sessionsBy.get(r.userId) ?? []; l.push(r); sessionsBy.set(r.userId, l); }
    const leaveBy = new Map(leaves.map(l => [l.userId, l]));

    // The office a point is inside, if any.
    const officeAt = (lat: number, lng: number) => offices.find(o => isInsideOffice(o, { lat, lng })) ?? null;
    const officeOfLocation = new Map<string, (typeof offices)[number]>();
    for (const o of offices) if (o.locationId && !officeOfLocation.has(o.locationId)) officeOfLocation.set(o.locationId, o);

    const people = employees.map(e => {
      const sessions = sessionsBy.get(e.userId!) ?? [];
      const first = sessions.find(s => s.checkInAt) ?? null;
      const last = sessions[sessions.length - 1] ?? null;
      // Where they last checked in (the most recent session with a position).
      const located = [...sessions].reverse().find(s => s.checkInLat != null && s.checkInLng != null) ?? null;
      const lat = located?.checkInLat ?? null;
      const lng = located?.checkInLng ?? null;
      const at = lat != null && lng != null ? officeAt(lat, lng) : null;
      const assigned = e.locationId ? officeOfLocation.get(e.locationId) ?? null : null;
      const leave = leaveBy.get(e.userId!);

      let status: OfficeMapStatus;
      if (first) {
        if (selected) status = at ? (at.id === selected.id ? 'PRESENT' : 'ELSEWHERE') : (lat == null ? 'PRESENT' : 'ELSEWHERE');
        else status = 'PRESENT';
      } else status = leave ? 'ON_LEAVE' : 'ABSENT';

      return {
        userId: e.userId!,
        employeeId: e.id,
        name: e.displayName,
        employeeCode: e.employeeCode,
        designation: e.designation,
        department: e.department?.name ?? null,
        email: e.workEmail || e.user?.email || null,
        phone: e.phone,
        avatarUrl: e.photoUrl || e.user?.avatarUrl || null,
        assignedOffice: assigned ? { id: assigned.id, name: assigned.name } : null,
        status,
        checkInAt: first?.checkInAt ?? null,
        checkOutAt: last?.checkOutAt ?? null,
        checkedInNow: !!(last?.checkInAt && !last.checkOutAt),
        totalMinutes: sessions.length ? sumWorkedMinutes(sessions as any) : 0,
        sessions: sessions.length,
        lat, lng,
        atOffice: at ? { id: at.id, name: at.name } : null,
        leaveType: leave ? `${leave.leaveType.name}${leave.halfDay ? ' (half day)' : ''}` : null,
      };
    });

    // Which people belong on this office's map.
    const visible = selected
      ? people.filter(p => p.assignedOffice?.id === selected.id || p.atOffice?.id === selected.id)
      : people;

    const count = (s: OfficeMapStatus) => visible.filter(p => p.status === s).length;
    res.json({
      date: date.toISOString().slice(0, 10),
      officeId: selected?.id ?? 'all',
      offices: offices.map(o => ({
        id: o.id, name: o.name, latitude: o.latitude, longitude: o.longitude, radiusMeters: o.radiusMeters,
        geofenceType: o.geofenceType, polygon: o.polygon, locationName: o.location?.name ?? null,
        assigned: people.filter(p => p.assignedOffice?.id === o.id).length,
      })),
      people: visible,
      counts: { total: visible.length, present: count('PRESENT'), elsewhere: count('ELSEWHERE'), onLeave: count('ON_LEAVE'), absent: count('ABSENT') },
      // People with no office assigned are only on the "All offices" view.
      unassigned: people.filter(p => !p.assignedOffice).length,
    });
  } catch (err) { next(err); }
}
