/**
 * Business logic for attendance terminals: who may be recognised (gallery),
 * and recording the check-in / check-out once someone is identified.
 *
 * Reuses the existing attendance pieces — the org's AttendancePolicy and
 * check-in/out rule (utils/attendanceRules.ts), the office network allowlist
 * (utils/attendanceVerification.ts), audit log, SSE, geofence events — so a
 * terminal check-in lands in attendance_records exactly like a web one, with
 * source 'DEVICE'. The web check-in endpoints themselves are not changed.
 */
import { prisma } from '../../utils/prisma';
import { getOrCreateAttendancePolicy } from '../../utils/faceVerification';
import { parseRule, evaluateRule, DEFAULT_CHECK_IN_RULE, DEFAULT_CHECK_OUT_RULE, type SignalResults } from '../../utils/attendanceRules';
import { verifyAgainstOfficesResolved } from '../../utils/attendanceVerification';
import { recordTransition } from '../../utils/attendanceGeofenceEvents';
import { locationTrackingEnabled } from '../../utils/attendanceAutoCheckout';
import { sseManager, SSEEvent } from '../../utils/sse';
import { logAction } from '../../utils/auditLog';
import type { GalleryPerson } from '../../utils/faceRecognition/identify';

/** A person who just got a result at a terminal gets "already recorded" for this long. */
export const COOLDOWN_SECONDS = Number(process.env.DEVICE_COOLDOWN_SECONDS) || 120;
const GALLERY_TTL_MS = 60_000;
const INELIGIBLE_EMPLOYMENT = new Set(['EXITED', 'SUSPENDED']);

/* ─── Gallery: enrolled faces of the device's org, cached briefly ─────────── */

const galleryCache = new Map<string, { at: number; people: GalleryPerson[] }>();

export async function getGallery(orgId: string): Promise<GalleryPerson[]> {
  const hit = galleryCache.get(orgId);
  if (hit && Date.now() - hit.at < GALLERY_TTL_MS) return hit.people;
  const rows = await prisma.faceEnrollment.findMany({
    where: { orgId, user: { isActive: true, orgId } },
    select: {
      userId: true, descriptors: true,
      user: { select: { name: true, employee: { select: { displayName: true, employeeCode: true, employmentStatus: true } } } },
    },
  });
  const people: GalleryPerson[] = rows
    .filter(r => !(r.user.employee && INELIGIBLE_EMPLOYMENT.has(r.user.employee.employmentStatus)))
    .map(r => ({
      userId: r.userId,
      name: r.user.employee?.displayName || r.user.name,
      employeeCode: r.user.employee?.employeeCode ?? null,
      descriptors: (Array.isArray(r.descriptors) ? r.descriptors : []) as number[][],
    }));
  galleryCache.set(orgId, { at: Date.now(), people });
  return people;
}

/* ─── Recording attendance ─────────────────────────────────────────────────── */

function todayDateOnly(): Date {
  // Same calendar-day rule as attendance.controller.ts (UTC date).
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

export function formatTime(d: Date, timezone: string | null | undefined): string {
  try {
    return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: timezone || 'UTC' }).format(d);
  } catch {
    return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' }).format(d);
  }
}

export type MarkResult =
  | { result: 'CHECKED_IN' | 'CHECKED_OUT'; recordId: string; at: Date }
  | { result: 'ALREADY_RECORDED'; at: Date | null; lastAction: 'CHECKED_IN' | 'CHECKED_OUT' | null }
  | { result: 'NOT_PERMITTED'; reason: string };

export async function markAttendance(input: {
  orgId: string;
  deviceId: string;
  officeLocationId: string;
  userId: string;
  ip: string;
  faceDistance: number;
  /** Called only when the org keeps check-in selfies, after the decision to record. */
  thumbnail: () => Promise<string | null>;
}): Promise<MarkResult> {
  const { orgId, userId, ip } = input;
  const now = new Date();
  const date = todayDateOnly();

  // Cooldown: a person still standing at the terminal must not flip straight to check-out.
  const recent = await prisma.attendanceDeviceEvent.findFirst({
    where: { orgId, userId, result: { in: ['CHECKED_IN', 'CHECKED_OUT'] }, createdAt: { gte: new Date(now.getTime() - COOLDOWN_SECONDS * 1000) } },
    orderBy: { createdAt: 'desc' },
  });
  if (recent) return { result: 'ALREADY_RECORDED', at: recent.createdAt, lastAction: recent.result as 'CHECKED_IN' | 'CHECKED_OUT' };

  const openSession = await prisma.attendanceRecord.findFirst({
    where: { userId, orgId, date, checkInAt: { not: null }, checkOutAt: null },
    orderBy: { checkInAt: 'desc' },
  });
  // Also covers a web check-in moments ago.
  if (openSession?.checkInAt && now.getTime() - openSession.checkInAt.getTime() < COOLDOWN_SECONDS * 1000) {
    return { result: 'ALREADY_RECORDED', at: openSession.checkInAt, lastAction: 'CHECKED_IN' };
  }
  const action: 'in' | 'out' = openSession ? 'out' : 'in';

  const [policy, office] = await Promise.all([
    getOrCreateAttendancePolicy(orgId),
    prisma.officeLocation.findFirst({ where: { id: input.officeLocationId, orgId } }),
  ]);
  if (!office || !office.isActive) return { result: 'NOT_PERMITTED', reason: "This terminal's office is not active — contact your administrator." };

  const rule = parseRule(action === 'in' ? policy.checkInRule : policy.checkOutRule, action === 'in' ? DEFAULT_CHECK_IN_RULE : DEFAULT_CHECK_OUT_RULE);
  // The terminal is fixed to its office, so "being at the office" is proven by the
  // device itself. The network allowlist (if the office has one) still applies to
  // the terminal's own public IP — a terminal carried off-site fails it.
  const geo = await verifyAgainstOfficesResolved([office], office.latitude, office.longitude, ip);
  const results: SignalResults = {
    location: rule.location ? true : null,
    network: rule.network ? (geo.networkStatus === 'not_configured' ? null : geo.networkStatus === 'matched') : null,
    face: rule.face ? true : null,
  };
  const outcome = evaluateRule(rule, results);
  if (rule.enforce && !outcome.passed) {
    return { result: 'NOT_PERMITTED', reason: "This terminal isn't on the office network — contact your administrator." };
  }

  const keepSelfie = policy.keepCheckInSelfie;
  const selfie = keepSelfie ? await input.thumbnail().catch(() => null) : null;
  const faceDistance = Number(input.faceDistance.toFixed(4));

  let recordId: string;
  if (action === 'in') {
    const record = await prisma.attendanceRecord.create({
      data: {
        orgId, userId, date,
        checkInAt: now, checkInLat: office.latitude, checkInLng: office.longitude, checkInIp: ip,
        checkInLocationOk: true, checkInNetworkOk: geo.networkOk,
        checkInFaceOk: true, checkInFaceDistance: faceDistance, checkInPassed: outcome.passed,
        ...(selfie ? { checkInSelfie: selfie } : {}),
        source: 'DEVICE',
      },
    });
    recordId = record.id;
    logAction(userId, 'CREATE', 'AttendanceRecord', record.id, { action: 'check_in', via: 'device', deviceId: input.deviceId, passed: outcome.passed, faceVerified: true });
  } else {
    const record = await prisma.attendanceRecord.update({
      where: { id: openSession!.id },
      data: {
        checkOutAt: now, checkOutLat: office.latitude, checkOutLng: office.longitude, checkOutIp: ip,
        checkOutLocationOk: true, checkOutNetworkOk: geo.networkOk,
        checkOutFaceOk: true, checkOutFaceDistance: faceDistance, checkOutPassed: outcome.passed,
        checkOutSource: 'DEVICE', outsideSince: null,
        ...(selfie ? { checkOutSelfie: selfie } : {}),
      },
    });
    recordId = record.id;
    logAction(userId, 'UPDATE', 'AttendanceRecord', record.id, { action: 'check_out', via: 'device', deviceId: input.deviceId, passed: outcome.passed, faceVerified: true });
  }

  try {
    if (locationTrackingEnabled(policy)) {
      await recordTransition({
        orgId, userId, recordId,
        officeLocationId: office.id, officeName: office.name,
        inside: action === 'in' ? true : null,
        lat: office.latitude, lng: office.longitude, accuracy: null,
        source: action === 'in' ? 'CHECK_IN' : 'CHECK_OUT',
      });
    }
  } catch { /* a failed event write must never fail the attendance itself */ }
  sseManager.broadcastAll(orgId, SSEEvent.ATTENDANCE_UPDATED, { userId, type: action === 'in' ? 'check_in' : 'check_out' });

  return { result: action === 'in' ? 'CHECKED_IN' : 'CHECKED_OUT', recordId, at: now };
}

/* ─── Housekeeping ─────────────────────────────────────────────────────────── */

const EVENT_RETENTION_DAYS = Number(process.env.DEVICE_EVENT_RETENTION_DAYS) || 90;

export async function purgeOldDeviceEvents(): Promise<number> {
  const cutoff = new Date(Date.now() - EVENT_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const { count } = await prisma.attendanceDeviceEvent.deleteMany({ where: { createdAt: { lt: cutoff } } });
  // A request that crashed mid-way leaves a PROCESSING row; after 10 minutes it is dead.
  await prisma.attendanceDeviceEvent.updateMany({
    where: { result: 'PROCESSING', createdAt: { lt: new Date(Date.now() - 10 * 60 * 1000) } },
    data: { result: 'FAILED' },
  });
  return count;
}
