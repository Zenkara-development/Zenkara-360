import { Response, NextFunction } from 'express';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '../../../utils/prisma';
import { AuthRequest } from '../../../middleware/authenticate';
import { isOrgWide } from '../../../middleware/requireAccess';
import { getPermCtx } from '../../../utils/permissions';
import { todayIn, localDateKey, orgTimezone, userTimezone, audit, computeDays, parseDateOnly, shiftDateFor, policyForUser } from '../../../utils/attendanceRegister';
import { AppError } from '../../../middleware/errorHandler';
import { verifyAgainstOfficesResolved, extractClientIp, sumWorkedMinutes, detectPtrHostname, checkHostnameAgainstIp, distanceMeters, distanceFromOffice } from '../../../utils/attendanceVerification';
import { parsePolygon, validatePolygon, toGeoJsonPolygon } from '../../../utils/geoPolygon';
import { recordTransition, lastGeofenceEvent, isUsableAccuracy, type GeofenceEventType } from '../../../utils/attendanceGeofenceEvents';
import { locationTrackingEnabled } from '../../../utils/attendanceAutoCheckout';
import { sseManager, SSEEvent } from '../../../utils/sse';
import { logAction } from '../../../utils/auditLog';
import { linkOfficeToLocation, syncLocationActive } from '../../../utils/officeLocationLink';
import {
  DescriptorSchema, SelfieSchema, MAX_ENROLLMENT_SAMPLES, assertPlausibleDescriptor,
  getOrCreateAttendancePolicy, checkFaceSignal, faceNotEnrolledError, faceRequiredError,
} from '../../../utils/faceVerification';
import {
  RuleSchema, DEFAULT_CHECK_IN_RULE, DEFAULT_CHECK_OUT_RULE, parseRule, evaluateRule, describeRule,
  type VerificationRule, type SignalResults,
} from '../../../utils/attendanceRules';
import { recordHeartbeat } from '../../../utils/attendanceAutoCheckout';
import { sendPushToUser } from '../../../utils/webPush';
import { minutesBeforeShiftEnd } from '../../../utils/attendanceEngine';
import { lateWarningOnCheckIn, attendanceAlertRecipients, fmtMinutes, localClock } from '../../../utils/attendanceAlerts';
import { createNotification } from '../../notifications/notifications.controller';

/**
 * An open session younger than this is "still running" (same rule the engine
 * uses). Looking it up by age instead of by today's date lets a night shift
 * that started yesterday evening be checked out after midnight.
 */
const OPEN_SESSION_MS = 20 * 3_600_000;
/** An approved early check-out may be used this long before its time. */
const EARLY_PERMISSION_GRACE_MS = 15 * 60_000;
const openSessionWhere = (userId: string) => ({
  userId, checkInAt: { not: null, gte: new Date(Date.now() - OPEN_SESSION_MS) }, checkOutAt: null,
});

const CheckSchema = z.object({
  lat: z.number(),
  lng: z.number(),
  /** 128-float descriptor from the browser face model — required when the org's AttendancePolicy demands it */
  faceDescriptor: DescriptorSchema.optional(),
  /** Small JPEG data URL captured with the descriptor; stored as evidence when the policy keeps selfies */
  selfie: SelfieSchema.optional(),
  /** Why the person is leaving early — required when the policy group asks for it (check-out only) */
  earlyReason: z.string().trim().max(500).optional(),
});

interface VerifiedSignals {
  rule: VerificationRule;
  passed: boolean;
  locationOk: boolean;
  networkOk: boolean;
  faceOk: boolean | null;
  faceDistance: number | null;
  ip: string;
  /** The geofence verdict, kept so the caller can record the crossing. */
  geo: { matchedLocationId: string | null; matchedLocationName: string | null; nearestDistanceMeters: number | null; locationOk: boolean } | null;
}

/**
 * Runs the org's rule for `action` against the three signals and either
 * returns the outcome (recorded on the row) or throws when the rule is
 * enforced and fails. Location/network are evaluated before any face data is
 * touched; a missing face on an enforced rule returns 428 so the client can
 * enrol or capture and retry.
 */
async function verifySignals(
  action: 'in' | 'out',
  req: AuthRequest,
  input: { lat: number; lng: number; faceDescriptor?: number[] },
): Promise<VerifiedSignals> {
  const orgId = req.user!.orgId;
  const userId = req.user!.id;
  const verb = action === 'in' ? 'check in' : 'check out';
  const policy = await getOrCreateAttendancePolicy(orgId);
  const rule = parseRule(action === 'in' ? policy.checkInRule : policy.checkOutRule, action === 'in' ? DEFAULT_CHECK_IN_RULE : DEFAULT_CHECK_OUT_RULE);

  const offices = await prisma.officeLocation.findMany({ where: { orgId, isActive: true } });
  if (rule.enforce && rule.location && rule.mode === 'ALL' && offices.length === 0) {
    throw new AppError(400, 'No office location is configured yet — ask an admin to set one up in HR Settings.');
  }
  const ip = extractClientIp(req);
  // Resolved variant: DDNS hostname entries in an office's allowlist are
  // expanded to their current IPs at verification time (attendanceVerification.ts).
  const geo = await verifyAgainstOfficesResolved(offices, input.lat, input.lng, ip);

  const results: SignalResults = {
    location: rule.location ? (offices.length > 0 && geo.locationOk) : null,
    // No allowlist anywhere = the signal doesn't exist for this org; never count it against the user
    network: rule.network ? (geo.networkStatus === 'not_configured' ? null : geo.networkStatus === 'matched') : null,
    face: null,
  };

  let faceDistance: number | null = null;
  if (rule.face) {
    const face = await checkFaceSignal(userId, policy.faceMatchThreshold, input.faceDescriptor);
    if (face.status === 'matched') { results.face = true; faceDistance = face.distance; }
    else if (face.status === 'mismatch') { results.face = false; faceDistance = face.distance; }
    else {
      // Not enrolled / not captured. Under ANY the other signals may still carry
      // the action; otherwise tell the client exactly what to do next.
      results.face = false;
      const without = evaluateRule(rule, results);
      if (rule.enforce && !without.passed) throw face.status === 'not_enrolled' ? faceNotEnrolledError(verb) : faceRequiredError(verb);
    }
  }

  const outcome = evaluateRule(rule, results);
  if (rule.enforce && !outcome.passed) {
    const why: string[] = [];
    if (outcome.failed.includes('location')) {
      why.push(offices.length === 0 ? 'no office location is configured'
        : geo.nearestDistanceMeters != null ? `you're about ${geo.nearestDistanceMeters}m from the office` : "we couldn't confirm your location");
    }
    if (outcome.failed.includes('network')) why.push("you don't appear to be on the office network");
    if (outcome.failed.includes('face')) why.push(`your face didn't match the one enrolled${faceDistance != null ? ` (score ${faceDistance.toFixed(2)}, needs ≤ ${policy.faceMatchThreshold})` : ''}`);
    const needs = rule.mode === 'ALL' ? `requires ${describeRule(rule)}` : `requires at least one of: ${describeRule(rule)}`;
    throw new AppError(403, `${action === 'in' ? 'Check-in' : 'Check-out'} blocked — ${why.join(', ')}. Your organisation's rule ${needs}. Ask a manager to add a manual entry if this is a legitimate exception.`);
  }

  return {
    rule, passed: outcome.passed, ip,
    locationOk: geo.locationOk, networkOk: geo.networkOk,
    faceOk: rule.face ? results.face : null, faceDistance,
    geo: {
      matchedLocationId: geo.matchedLocationId,
      matchedLocationName: geo.matchedLocationName,
      nearestDistanceMeters: geo.nearestDistanceMeters,
      locationOk: geo.locationOk,
    },
  };
}

/**
 * Records the boundary crossing implied by a check-in or a check-out.
 *
 * Only for organisations that have actually opted into location tracking —
 * an org that hasn't must not accumulate a trail of where its people were.
 * The transition rule means a check-in while already recorded as "inside"
 * writes nothing, so the same arrival never produces two events.
 */
async function recordCheckInCrossing(
  orgId: string,
  userId: string,
  recordId: string,
  v: VerifiedSignals,
  lat: number,
  lng: number,
  source: 'CHECK_IN' | 'CHECK_OUT' = 'CHECK_IN',
) {
  try {
    const policy = await getOrCreateAttendancePolicy(orgId);
    if (!locationTrackingEnabled(policy)) return;
    await recordTransition({
      orgId, userId, recordId,
      officeLocationId: v.geo?.matchedLocationId ?? null,
      officeName: v.geo?.matchedLocationName ?? null,
      inside: v.geo?.locationOk ?? null,
      lat, lng, accuracy: null,
      source,
    });
  } catch {
    // A failed event write must never fail the check-in itself.
  }
}

/** POST /hr/attendance/check-in — starts a new session; a day can have several. */
export async function checkIn(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const { lat, lng, faceDescriptor, selfie } = CheckSchema.parse(req.body);
    const orgId = req.user!.orgId;
    const userId = req.user!.id;
    // The day this session belongs to is the date its shift started, in the
    // person's time zone (policy group, else organisation) — not the server's
    // UTC date, and for a night shift checked into after midnight, yesterday.
    const date = shiftDateFor((await policyForUser(orgId, userId)).policy);

    // Block only if there's already an OPEN session (checked in, not yet
    // checked out) — a completed earlier session (lunch break, a finished
    // half-shift) doesn't block a new check-in.
    const openSession = await prisma.attendanceRecord.findFirst({ where: openSessionWhere(userId) });
    if (openSession) throw new AppError(400, "You're already checked in — check out first before starting a new session.");

    const policy = await getOrCreateAttendancePolicy(orgId);
    const v = await verifySignals('in', req, { lat, lng, faceDescriptor });

    const record = await prisma.attendanceRecord.create({
      data: {
        orgId, userId, date,
        checkInAt: new Date(), checkInLat: lat, checkInLng: lng, checkInIp: v.ip,
        checkInLocationOk: v.locationOk, checkInNetworkOk: v.networkOk,
        checkInFaceOk: v.faceOk, checkInFaceDistance: v.faceDistance, checkInPassed: v.passed,
        ...(v.faceOk && policy.keepCheckInSelfie && selfie ? { checkInSelfie: selfie } : {}),
        source: 'SELF',
      },
    });

    logAction(userId, 'CREATE', 'AttendanceRecord', record.id, { action: 'check_in', passed: v.passed, faceVerified: v.faceOk ?? undefined });
    await recordCheckInCrossing(orgId, userId, record.id, v, lat, lng);
    sseManager.broadcastAll(orgId, SSEEvent.ATTENDANCE_UPDATED, { userId, type: 'check_in' });
    // Late warnings (when the policy group uses them): tells the employee which warning this is.
    const lateWarning = await lateWarningOnCheckIn(orgId, userId, date, record.checkInAt!);
    res.json({ ...record, lateWarning });
  } catch (err) { next(err); }
}

/** POST /hr/attendance/check-out — closes the currently-open session. */
export async function checkOut(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const { lat, lng, faceDescriptor, selfie, earlyReason } = CheckSchema.parse(req.body);
    const orgId = req.user!.orgId;
    const userId = req.user!.id;
    // The open session may have started yesterday (night shift); it keeps its own date.
    const openSession = await prisma.attendanceRecord.findFirst({
      where: openSessionWhere(userId),
      orderBy: { checkInAt: 'desc' },
    });
    if (!openSession) throw new AppError(400, "You haven't checked in yet — nothing to check out of.");

    // Leaving early needs a reason when the person's policy group asks for one
    // (not on a weekly off or holiday, nor with an afternoon half-day leave).
    const now = new Date();
    const { policy: shift, locationId } = await policyForUser(orgId, userId);
    let earlyBy = 0;
    if (shift.earlyCheckoutReasonEnabled) {
      const before = minutesBeforeShiftEnd(shift, now);
      if (before > (shift.earlyCheckoutReasonMinutes ?? 10)) {
        const d = openSession.date;
        const off = shift.weeklyOffs.includes(d.getUTCDay())
          || (await prisma.holiday.findMany({ where: { orgId, date: d, isOptional: false }, select: { locationIds: true } }))
            .some(h => h.locationIds.length === 0 || (!!locationId && h.locationIds.includes(locationId)));
        const pmLeave = await prisma.leaveRequest.count({ where: { orgId, userId, status: 'APPROVED', startDate: { lte: d }, endDate: { gte: d }, OR: [{ halfDay: false }, { halfDayPeriod: 'PM' }] } });
        if (!off && !pmLeave) earlyBy = before;
      }
    }
    // An approved early check-out permission for this day covers leaving from
    // its time (15 minutes' grace) — no reason asked, nobody alerted again.
    let permission: { id: string; reason: string; checkOutAt: Date | null } | null = null;
    let pendingPermission = false;
    if (earlyBy) {
      const asked = await prisma.attendanceRequest.findMany({
        where: { orgId, userId, date: openSession.date, type: 'EARLY_CHECKOUT', status: { in: ['APPROVED', 'PENDING'] } },
        select: { id: true, status: true, reason: true, checkOutAt: true },
      }).catch(() => [] as { id: string; status: string; reason: string; checkOutAt: Date | null }[]);
      permission = asked.find(r => r.status === 'APPROVED' && (!r.checkOutAt || r.checkOutAt.getTime() - EARLY_PERMISSION_GRACE_MS <= now.getTime())) ?? null;
      pendingPermission = asked.some(r => r.status === 'PENDING');
      const approvedLater = asked.find(r => r.status === 'APPROVED' && !permission);
      if (!permission && (!earlyReason || earlyReason.length < 3)) {
        const why = approvedLater
          ? ` Your approved permission is from ${localClock(approvedLater.checkOutAt!, shift.timezone)} — to leave before that, give a reason.`
          : pendingPermission ? ' Your early check-out request is still waiting for approval — to leave now, give a reason.' : '';
        const err = new AppError(428, `You're checking out ${fmtMinutes(earlyBy)} before your shift ends at ${shift.shiftEnd}.${why || ' Please give a reason — it goes to your manager, team lead and HR.'}`);
        (err as any).code = 'EARLY_CHECKOUT_REASON';
        throw err;
      }
    }
    const savedReason = permission ? `Approved early check-out: ${permission.reason}` : earlyReason;

    // By default the check-out rule is recorded but not enforced — an employee
    // who legitimately leaves the office (client visit, end of day from home)
    // can still log a checkout time. Orgs can flip `enforce` in HR Settings.
    const policy = await getOrCreateAttendancePolicy(orgId);
    const v = await verifySignals('out', req, { lat, lng, faceDescriptor });

    const record = await prisma.attendanceRecord.update({
      where: { id: openSession.id },
      data: {
        checkOutAt: now, checkOutLat: lat, checkOutLng: lng, checkOutIp: v.ip,
        ...(earlyBy ? { earlyCheckoutReason: savedReason!, earlyCheckoutMinutes: earlyBy } : {}),
        checkOutLocationOk: v.locationOk, checkOutNetworkOk: v.networkOk,
        checkOutFaceOk: v.faceOk, checkOutFaceDistance: v.faceDistance, checkOutPassed: v.passed,
        checkOutSource: 'SELF', outsideSince: null,
        ...(v.faceOk && policy.keepCheckInSelfie && selfie ? { checkOutSelfie: selfie } : {}),
      },
    });

    logAction(userId, 'UPDATE', 'AttendanceRecord', record.id, { action: 'check_out', passed: v.passed, faceVerified: v.faceOk ?? undefined, ...(earlyBy ? { earlyMinutes: earlyBy, ...(permission ? { permissionId: permission.id } : {}) } : {}) });
    await recordCheckInCrossing(orgId, userId, record.id, v, lat, lng, 'CHECK_OUT');
    sseManager.broadcastAll(orgId, SSEEvent.ATTENDANCE_UPDATED, { userId, type: 'check_out' });
    if (earlyBy && !permission) {
      // Tell the reporting manager, team lead(s) and HR, with the reason.
      const me = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
      const recipients = await attendanceAlertRecipients(orgId, userId);
      for (const r of recipients) {
        await createNotification({
          orgId, userId: r.userId, type: 'ATTENDANCE_EARLY_CHECKOUT',
          title: `${me?.name ?? 'An employee'} checked out ${fmtMinutes(earlyBy)} early`,
          body: `Left at ${localClock(now, shift.timezone)}; shift ends ${shift.shiftEnd}. Reason: ${earlyReason}`,
          entityType: 'ATTENDANCE_RECORD', entityId: record.id,
        }).catch(() => {});
      }
    }
    res.json(record);
  } catch (err) { next(err); }
}

/** GET /hr/attendance/me?month=YYYY-MM — every session, grouped client-side by date. */
export async function myAttendance(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const userId = req.user!.id;
    const month = (req.query.month as string) || localDateKey(new Date(), await userTimezone(orgId, userId)).slice(0, 7);
    const [y, m] = month.split('-').map(Number);
    const from = new Date(Date.UTC(y, m - 1, 1));
    const to = new Date(Date.UTC(y, m, 1));

    const records = await prisma.attendanceRecord.findMany({
      where: { orgId, userId, date: { gte: from, lt: to } },
      orderBy: [{ date: 'desc' }, { checkInAt: 'desc' }],
    });
    res.json(records);
  } catch (err) { next(err); }
}

/** GET /hr/attendance/today — manager view of every active employee's sessions + live status today */
export async function todayStatus(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const date = todayIn(await orgTimezone(orgId));

    // HR / admins see everyone; a TL or manager sees the people below them.
    let only: string[] | undefined;
    if (!(await isOrgWide(req, 'hr.attendance.read'))) {
      only = (await getPermCtx(req.user!)).reportUserIds;
      if (only.length === 0) throw new AppError(403, 'Only managers with a team, HR or admins can see this');
    }
    const [users, records] = await Promise.all([
      prisma.user.findMany({ where: { orgId, isActive: true, ...(only ? { id: { in: only } } : {}) }, select: { id: true, name: true, role: true, avatarUrl: true } }),
      prisma.attendanceRecord.findMany({ where: { orgId, date, ...(only ? { userId: { in: only } } : {}) }, orderBy: { checkInAt: 'asc' } }),
    ]);
    const byUser = new Map<string, typeof records>();
    for (const r of records) {
      const list = byUser.get(r.userId) || [];
      list.push(r);
      byUser.set(r.userId, list);
    }
    const rows = users.map(u => {
      const sessions = byUser.get(u.id) || [];
      const last = sessions[sessions.length - 1] || null;
      return {
        user: u,
        sessions,
        // Kept for any caller still expecting a single "today's record" —
        // the most recent session, same shape as before this feature.
        record: last,
        isCheckedInNow: !!(last && last.checkInAt && !last.checkOutAt),
        totalMinutes: sumWorkedMinutes(sessions),
      };
    });
    res.json(rows);
  } catch (err) { next(err); }
}

/** GET /hr/attendance?userId=&from=&to= — manager report, date range */
export async function listAttendance(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const { userId, from, to } = req.query as Record<string, string>;
    const where: any = { orgId };
    if (userId) where.userId = userId;
    if (from || to) {
      where.date = {};
      if (from) where.date.gte = new Date(from);
      if (to) where.date.lte = new Date(to);
    }
    const records = await prisma.attendanceRecord.findMany({
      where,
      include: { user: { select: { id: true, name: true, avatarUrl: true } } },
      orderBy: [{ date: 'desc' }, { checkInAt: 'desc' }],
      take: 500,
    });
    res.json(records);
  } catch (err) { next(err); }
}

const ManualEntrySchema = z.object({
  userId: z.string(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD'),
  checkInAt: z.string().nullable().optional(),
  checkOutAt: z.string().nullable().optional(),
  notes: z.string().optional(),
});

/** POST /hr/attendance/manual — manager adds a session for an employee, bypassing geofence/IP checks.
 *  Always creates a new session row rather than upserting one-per-day — a
 *  day can have several sessions now, so there's no longer a single slot to
 *  overwrite; use this to add a missed/forgotten session alongside whatever
 *  the employee already logged themselves. */
export async function manualEntry(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const data = ManualEntrySchema.parse(req.body);
    const orgId = req.user!.orgId;
    const target = await prisma.user.findFirst({ where: { id: data.userId, orgId } });
    if (!target) throw new AppError(404, 'User not found');

    const date = parseDateOnly(data.date);
    const checkInAt = data.checkInAt ? new Date(data.checkInAt) : null;
    const checkOutAt = data.checkOutAt ? new Date(data.checkOutAt) : null;
    if ((checkInAt && isNaN(checkInAt.getTime())) || (checkOutAt && isNaN(checkOutAt.getTime()))) throw new AppError(400, 'Invalid time');
    if (!checkInAt) throw new AppError(400, 'A session needs a check-in time');
    if (checkOutAt && checkOutAt <= checkInAt) throw new AppError(400, 'Check-out must be after check-in');
    // Refuse a session that overlaps one already recorded that day.
    const existing = await prisma.attendanceRecord.findMany({ where: { orgId, userId: data.userId, date } });
    const inT = checkInAt.getTime(), outT = checkOutAt ? checkOutAt.getTime() : Number.POSITIVE_INFINITY;
    if (existing.some(s => (s.checkInAt?.getTime() ?? 0) < outT && (s.checkOutAt?.getTime() ?? Number.POSITIVE_INFINITY) > inT)) {
      throw new AppError(409, 'That session overlaps one already recorded that day');
    }

    const record = await prisma.attendanceRecord.create({
      data: { orgId, userId: data.userId, date, checkInAt, checkOutAt, notes: data.notes, source: 'MANUAL' },
    });

    // Same trail as every other correction, then refresh the day's status.
    await audit(orgId, req.user!.id, {
      userId: data.userId, date, entityType: 'ATTENDANCE_RECORD', entityId: record.id, action: 'REGULARISE',
      before: null, after: { checkInAt: record.checkInAt, checkOutAt: record.checkOutAt }, reason: data.notes || 'Session added by HR',
    });
    await computeDays(orgId, data.userId, date, date);
    logAction(req.user!.id, 'CREATE', 'AttendanceRecord', record.id, { action: 'manual_entry', targetUserId: data.userId });
    sseManager.broadcastAll(orgId, SSEEvent.ATTENDANCE_UPDATED, { userId: data.userId, type: 'manual' });
    res.json(record);
  } catch (err) { next(err); }
}

// ─── Office Locations (admin) ────────────────────────────────────────────────

const OfficeLocationSchema = z.object({
  name: z.string().min(1),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  radiusMeters: z.number().int().min(10).max(50000).optional(),
  allowedIps: z.string().optional().nullable(),
  isActive: z.boolean().optional(),
  /** CIRCLE (the original centre + radius) or POLYGON (a drawn boundary). */
  geofenceType: z.enum(['CIRCLE', 'POLYGON']).optional(),
  /** GeoJSON Polygon — see utils/geoPolygon.ts. Validated here, never trusted. */
  polygon: z.unknown().optional().nullable(),
});

/**
 * Turns a submitted office location into the row to store.
 *
 * The polygon is validated on the server — three points minimum, in range,
 * no self-intersection, non-zero area — and the centre is derived from it,
 * so `latitude`/`longitude` always describe the office even when the
 * boundary is an irregular shape. A circle keeps the values the admin typed.
 */
type OfficeLocationInput = {
  name?: string;
  latitude?: number;
  longitude?: number;
  radiusMeters?: number;
  allowedIps?: string | null;
  isActive?: boolean;
  geofenceType?: 'CIRCLE' | 'POLYGON';
  polygon?: unknown;
};

function officeLocationData(
  data: OfficeLocationInput,
  existing?: { name: string; latitude: number; longitude: number; radiusMeters: number; geofenceType: string; polygon: unknown } | null,
) {
  const type = (data.geofenceType ?? existing?.geofenceType ?? 'CIRCLE').toUpperCase();
  const name = data.name ?? existing?.name;
  if (!name) throw new AppError(400, 'This office needs a name.');

  if (type === 'POLYGON') {
    const ring = parsePolygon(data.polygon ?? existing?.polygon);
    if (!ring) {
      throw new AppError(400, 'This office needs a boundary — draw at least three points on the map.');
    }
    const check = validatePolygon(ring);
    if (!check.ok) throw new AppError(400, check.error);
    return {
      name,
      geofenceType: 'POLYGON',
      polygon: toGeoJsonPolygon(ring) as any,
      areaSquareMeters: check.areaSquareMeters,
      latitude: check.centroid.lat,
      longitude: check.centroid.lng,
      // Kept for the legacy fields; the polygon check never uses it.
      radiusMeters: existing?.radiusMeters ?? 150,
    };
  }

  const latitude = data.latitude ?? existing?.latitude;
  const longitude = data.longitude ?? existing?.longitude;
  if (latitude == null || longitude == null) {
    throw new AppError(400, 'This office needs a latitude and longitude.');
  }
  return {
    name,
    geofenceType: 'CIRCLE',
    // Switching back to a circle clears any boundary that was drawn before.
    polygon: Prisma.DbNull,
    areaSquareMeters: null,
    latitude,
    longitude,
    radiusMeters: data.radiusMeters ?? existing?.radiusMeters ?? 150,
  };
}

export async function listOfficeLocations(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const locations = await prisma.officeLocation.findMany({ where: { orgId: req.user!.orgId }, orderBy: { createdAt: 'asc' } });
    res.json(locations);
  } catch (err) { next(err); }
}

// Returns the caller's public IP exactly as check-in/check-out will see it —
// reuses extractClientIp so "populate automatically" in the Allowed IPs field
// can never disagree with what actually gets verified at check-in time.
export async function myIp(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const ip = extractClientIp(req);
    res.json({ ip });
  } catch (err) { next(err); }
}

// GET /hr/attendance/my-host — best-effort reverse-DNS of the caller's
// current public IP, for the "Use my DNS name" button. `verified` is true
// only when the discovered name forward-resolves back to the same IP
// (otherwise putting it in the allowlist would never match at check-in).
// A null host is the normal case for ISP dynamic IPs — the UI then guides
// the admin to a DDNS hostname instead.
export async function myHost(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const ip = extractClientIp(req);
    const ptr = await detectPtrHostname(ip);
    res.json({ ip, host: ptr?.host ?? null, verified: ptr?.verified ?? false });
  } catch (err) { next(err); }
}

const CheckHostSchema = z.object({ host: z.string().min(1).max(253).regex(/^[a-z0-9.-]+$/i, 'Hostname only — letters, digits, dots, hyphens') });

// GET /hr/attendance/check-host?host=office.myco.ddns.net — verifies a typed
// DDNS hostname: what it resolves to right now, and whether that matches the
// caller's current public IP. Lets the admin confirm their DDNS setup from
// the office before saving, instead of discovering a typo at check-in time.
export async function checkHost(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const { host } = CheckHostSchema.parse({ host: req.query.host });
    const ip = extractClientIp(req);
    const result = await checkHostnameAgainstIp(host, ip);
    res.json({ ...result, yourIp: ip });
  } catch (err) { next(err); }
}

export async function createOfficeLocation(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const data = OfficeLocationSchema.parse(req.body);
    const payload = officeLocationData(data);
    const location = await prisma.officeLocation.create({ data: { ...payload, orgId: req.user!.orgId } });
    // Link to an HR Location so it shows in the Add Person "Location" dropdown.
    location.locationId = await linkOfficeToLocation(req.user!.orgId, location);
    logAction(req.user!.id, 'CREATE', 'OfficeLocation', location.id, { geofenceType: payload.geofenceType });
    res.status(201).json(location);
  } catch (err) { next(err); }
}

export async function updateOfficeLocation(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const data = OfficeLocationSchema.partial().parse(req.body);
    const existing = await prisma.officeLocation.findFirst({ where: { id: req.params.id, orgId: req.user!.orgId } });
    if (!existing) throw new AppError(404, 'Office location not found');
    const payload = officeLocationData(data, existing);
    const location = await prisma.officeLocation.update({
      where: { id: existing.id },
      data: {
        ...payload,
        ...(data.allowedIps !== undefined ? { allowedIps: data.allowedIps || null } : {}),
        ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
      },
    });
    if (!location.locationId) location.locationId = await linkOfficeToLocation(req.user!.orgId, location);
    else if (data.isActive !== undefined) await syncLocationActive(req.user!.orgId, location.locationId);
    logAction(req.user!.id, 'UPDATE', 'OfficeLocation', location.id, { geofenceType: payload.geofenceType });
    res.json(location);
  } catch (err) { next(err); }
}

export async function deleteOfficeLocation(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    await prisma.officeLocation.deleteMany({ where: { id: req.params.id, orgId: req.user!.orgId } });
    res.json({ message: 'Office location deleted' });
  } catch (err) { next(err); }
}


// ─── Attendance policy (per org) ─────────────────────────────────────────────

/** GET /hr/attendance/policy — any staff role; also tells the caller whether they're enrolled. */
export async function getPolicy(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const [policy, enrollment] = await Promise.all([
      getOrCreateAttendancePolicy(req.user!.orgId),
      prisma.faceEnrollment.findUnique({ where: { userId: req.user!.id }, select: { samples: true, enrolledAt: true, updatedAt: true, referenceSelfie: true } }),
    ]);
    const checkInRule = parseRule(policy.checkInRule, DEFAULT_CHECK_IN_RULE);
    const checkOutRule = parseRule(policy.checkOutRule, DEFAULT_CHECK_OUT_RULE);
    res.json({
      ...policy, checkInRule, checkOutRule,
      /** Convenience for the client: is a face ever needed (enrolment prompts)? */
      faceVerificationRequired: checkInRule.face || checkOutRule.face,
      myEnrollment: enrollment,
    });
  } catch (err) { next(err); }
}

const PolicySchema = z.object({
  checkInRule: RuleSchema.optional(),
  checkOutRule: RuleSchema.optional(),
  faceMatchThreshold: z.number().min(0.3).max(0.8).optional(),
  keepCheckInSelfie: z.boolean().optional(),
  autoCheckoutOnLeave: z.boolean().optional(),
  autoCheckoutAfterMinutes: z.number().int().min(1).max(240).optional(),
  heartbeatTimeoutMinutes: z.number().int().min(0).max(24 * 60).optional(),
  shareLiveLocation: z.boolean().optional(),
  locationRetentionDays: z.number().int().min(1).max(365).optional(),
  nudgeAfterMinutes: z.number().int().min(0).max(24 * 60).optional(),
  nudgeRepeatMinutes: z.number().int().min(5).max(24 * 60).optional(),
});

const HeartbeatSchema = z.object({
  lat: z.number(),
  lng: z.number(),
  /** GPS accuracy radius in metres, from the Geolocation API */
  accuracy: z.number().min(0).optional(),
});

/** POST /hr/attendance/heartbeat — location ping while checked in; may auto check-out (see attendanceAutoCheckout.ts). */
export async function heartbeat(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const { lat, lng, accuracy } = HeartbeatSchema.parse(req.body);
    res.json(await recordHeartbeat(req.user!.orgId, req.user!.id, lat, lng, accuracy));
  } catch (err) { next(err); }
}

/** PATCH /hr/attendance/policy — managers. */
export async function updatePolicy(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const data = PolicySchema.parse(req.body);
    const policy = await prisma.attendancePolicy.upsert({
      where: { orgId: req.user!.orgId },
      create: { orgId: req.user!.orgId, ...data },
      update: data,
    });
    logAction(req.user!.id, 'UPDATE', 'AttendancePolicy', policy.id, data);
    const checkInRule = parseRule(policy.checkInRule, DEFAULT_CHECK_IN_RULE);
    const checkOutRule = parseRule(policy.checkOutRule, DEFAULT_CHECK_OUT_RULE);
    res.json({ ...policy, checkInRule, checkOutRule, faceVerificationRequired: checkInRule.face || checkOutRule.face });
  } catch (err) { next(err); }
}

// ─── Face enrolment ──────────────────────────────────────────────────────────

const EnrolSchema = z.object({
  descriptors: z.array(DescriptorSchema).min(1).max(MAX_ENROLLMENT_SAMPLES),
  referenceSelfie: SelfieSchema.optional(),
  /** Every captured sample image, kept so a reviewer can look at them later. */
  sampleImages: z.array(SelfieSchema).min(1).max(MAX_ENROLLMENT_SAMPLES).optional(),
});

/**
 * POST /hr/attendance/face/enrol — the caller enrols their face for the first time.
 *
 * Only ever creates. Replacing an existing enrolment is a different act and
 * a different endpoint: it needs Super Admin approval (see
 * attendanceFace.controller.ts). Without that check the enrolment endpoint
 * was an overwrite-in-place, which is exactly the bypass this workflow is
 * meant to close.
 */
export async function enrolFace(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const { descriptors, referenceSelfie, sampleImages } = EnrolSchema.parse(req.body);
    descriptors.forEach(assertPlausibleDescriptor);
    const orgId = req.user!.orgId;
    const userId = req.user!.id;

    const existing = await prisma.faceEnrollment.findUnique({ where: { userId }, select: { id: true } });
    if (existing) {
      throw new AppError(409, 'You already have an active Face ID. Use Re-enrol — your new samples are sent to a Super Admin for approval.');
    }

    let enrollment;
    try {
      enrollment = await prisma.faceEnrollment.create({
        data: {
          orgId, userId, descriptors, samples: descriptors.length,
          referenceSelfie: referenceSelfie ?? null,
          ...(sampleImages ? { sampleImages: sampleImages as any } : {}),
        },
        select: { samples: true, enrolledAt: true, updatedAt: true, referenceSelfie: true },
      });
    } catch (err: any) {
      // Two tabs enrolment at once — the unique index on userId settles it.
      if (err?.code === 'P2002') {
        throw new AppError(409, 'You already have an active Face ID. Use Re-enrol — your new samples are sent to a Super Admin for approval.');
      }
      throw err;
    }
    logAction(userId, 'CREATE', 'FaceEnrollment', userId, { samples: descriptors.length });
    res.json(enrollment);
  } catch (err) { next(err); }
}

/**
 * DELETE /hr/attendance/face/me — the caller removes their own enrolment.
 *
 * Org owners only (the route is gated on SUPER_ADMIN). Employees cannot
 * delete their own Face ID: a replacement goes through the re-enrolment
 * approval workflow instead, and nothing here may become a way around it.
 */
export async function deleteMyFace(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    await prisma.faceEnrollment.deleteMany({ where: { userId: req.user!.id } });
    logAction(req.user!.id, 'DELETE', 'FaceEnrollment', req.user!.id, {});
    res.json({ ok: true });
  } catch (err) { next(err); }
}

/** GET /hr/attendance/face — managers: who in the org is enrolled. */
export async function listEnrollments(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const rows = await prisma.faceEnrollment.findMany({
      where: { orgId: req.user!.orgId },
      select: { userId: true, samples: true, enrolledAt: true, user: { select: { name: true, email: true, role: true } } },
      orderBy: { enrolledAt: 'desc' },
    });
    res.json(rows);
  } catch (err) { next(err); }
}

/**
 * DELETE /hr/attendance/face/:userId — an org owner resets someone's enrolment
 * (they enrol again next check-in).
 *
 * Super Admin only. Managers used to be able to call this, which was a way
 * around the re-enrolment approval policy: wiping a face is the same act as
 * replacing one, so it now takes the same authority. Any re-enrolment
 * request still waiting for that employee is closed out at the same time —
 * otherwise a request raised before the reset could quietly put a face back.
 */
export async function deleteUserFace(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const target = await prisma.user.findFirst({ where: { id: req.params.userId, orgId: req.user!.orgId }, select: { id: true } });
    if (!target) throw new AppError(404, 'User not found');
    await prisma.faceEnrollment.deleteMany({ where: { userId: target.id } });
    const pending = await prisma.faceReenrollmentRequest.findMany({
      where: { orgId: req.user!.orgId, userId: target.id, status: 'PENDING' },
      select: { id: true },
    });
    if (pending.length) {
      await prisma.faceReenrollmentRequest.updateMany({
        where: { id: { in: pending.map(p => p.id) } },
        data: {
          status: 'REJECTED',
          reviewedBy: req.user!.id,
          reviewedAt: new Date(),
          decidedAt: new Date(),
          rejectionReason: 'Face ID reset by an administrator.',
          descriptors: [] as any,
          sampleImages: [] as any,
        },
      });
    }
    logAction(req.user!.id, 'DELETE', 'FaceEnrollment', target.id, { resetBy: req.user!.id });
    res.json({ ok: true });
  } catch (err) { next(err); }
}


// ─── Live location (managers) ────────────────────────────────────────────────

const STALE_AFTER_MS = 3 * 60_000;

/** GET /hr/attendance/live — every open session's last known position, plus offices for the map. */
export async function liveLocations(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const policy = await getOrCreateAttendancePolicy(orgId);
    if (!policy.shareLiveLocation) throw new AppError(403, 'Live location sharing is switched off for your organisation — enable it under HR Settings → Attendance.');
    const [sessions, offices] = await Promise.all([
      prisma.attendanceRecord.findMany({
        where: { orgId, checkInAt: { not: null, gte: new Date(Date.now() - OPEN_SESSION_MS) }, checkOutAt: null },
        include: { user: { select: { id: true, name: true, role: true, avatarUrl: true, department: true } } },
        orderBy: { checkInAt: 'asc' },
      }),
      prisma.officeLocation.findMany({ where: { orgId, isActive: true }, select: { id: true, name: true, latitude: true, longitude: true, radiusMeters: true, geofenceType: true, polygon: true } }),
    ]);
    const now = Date.now();
    res.json({
      generatedAt: new Date(),
      offices,
      people: sessions.map(s => {
        const lat = s.lastSeenLat ?? s.checkInLat;
        const lng = s.lastSeenLng ?? s.checkInLng;
        const seenAt = s.lastSeenAt ?? s.checkInAt;
        const nearest = lat != null && lng != null && offices.length
          ? offices.reduce((best, o) => { const d = distanceFromOffice(o, { lat, lng }); return d < best.d ? { d, name: o.name } : best; }, { d: Infinity, name: '' })
          : null;
        return {
          user: s.user,
          recordId: s.id,
          checkInAt: s.checkInAt,
          lat, lng,
          seenAt,
          /** true = last fix older than 3 min (app closed / no signal) */
          stale: seenAt ? now - new Date(seenAt).getTime() > STALE_AFTER_MS : true,
          inside: s.lastSeenInside ?? s.checkInLocationOk,
          nearestOffice: nearest && Number.isFinite(nearest.d) ? { name: nearest.name, distanceMeters: Math.round(nearest.d) } : null,
          outsideSince: s.outsideSince,
        };
      }),
    });
  } catch (err) { next(err); }
}

/** GET /hr/attendance/trail/:userId?date=YYYY-MM-DD — one person's pings and sessions for a day. */
export async function locationTrail(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const policy = await getOrCreateAttendancePolicy(orgId);
    if (!policy.shareLiveLocation) throw new AppError(403, 'Live location sharing is switched off for your organisation.');
    const user = await prisma.user.findFirst({ where: { id: req.params.userId, orgId }, select: { id: true, name: true } });
    if (!user) throw new AppError(404, 'User not found');
    const dateStr = typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date) ? req.query.date : localDateKey(new Date(), await orgTimezone(orgId));
    const from = new Date(`${dateStr}T00:00:00.000Z`);
    const to = new Date(from.getTime() + 86_400_000);
    const [pings, sessions] = await Promise.all([
      prisma.attendanceLocationPing.findMany({ where: { orgId, userId: user.id, at: { gte: from, lt: to } }, orderBy: { at: 'asc' }, select: { at: true, lat: true, lng: true, accuracy: true, inside: true } }),
      prisma.attendanceRecord.findMany({ where: { orgId, userId: user.id, date: from }, orderBy: { checkInAt: 'asc' } }),
    ]);
    res.json({ user, date: dateStr, pings, sessions });
  } catch (err) { next(err); }
}

/** POST /hr/attendance/locate/:userId — asks that person's open app to send a ping right now (SSE). */
export async function requestLocate(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const policy = await getOrCreateAttendancePolicy(orgId);
    if (!policy.shareLiveLocation) throw new AppError(403, 'Live location sharing is switched off for your organisation.');
    const target = await prisma.user.findFirst({ where: { id: req.params.userId, orgId }, select: { id: true } });
    if (!target) throw new AppError(404, 'User not found');
    const connected = sseManager.isUserConnected(orgId, target.id);
    if (connected) {
      sseManager.sendToUsers(orgId, [target.id], SSEEvent.ATTENDANCE_LOCATE, { requestedBy: req.user!.id, at: new Date() });
    } else {
      // App isn't open anywhere — a push notification is the only way to reach the device.
      // The service worker relays it to any background tab, or the person taps to open the app.
      await sendPushToUser(target.id, {
        title: 'Attendance — location requested',
        body: 'Your manager asked for your current location. Tap to open the app and update it.',
        url: '/hr/attendance',
        tag: 'attendance-location', type: 'attendance:locate',
      });
    }
    logAction(req.user!.id, 'READ', 'AttendanceRecord', target.id, { action: 'locate_request', via: connected ? 'sse' : 'push' });
    res.json({ requested: true, via: connected ? 'sse' : 'push' });
  } catch (err) { next(err); }
}
