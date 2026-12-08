/**
 * Endpoints called BY an attendance terminal (Raspberry Pi):
 *   POST /api/devices/activate     one-time code → device secret
 *   GET  /api/devices/me           identity + settings
 *   POST /api/devices/heartbeat    health report
 *   POST /api/devices/attendance   2–3 JPEG frames → identify → check in/out
 *
 * Privacy: frames are processed in memory and dropped. Responses and logs
 * never contain descriptors, distances or images; only the person's display
 * name and employee code are returned on a successful match.
 */
import { Response, NextFunction } from 'express';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '../../utils/prisma';
import { AppError } from '../../middleware/errorHandler';
import { getOrCreateAttendancePolicy } from '../../utils/faceVerification';
import { analyzeFrames, makeEvidenceThumbnail, faceEngineStatus, FaceEngineBusyError, FaceEngineUnavailableError } from '../../utils/faceRecognition';
import { identify, effectiveThreshold, MIN_AGREEING_FRAMES } from '../../utils/faceRecognition/identify';
import { DeviceRequest, sha256, newDeviceSecret, normalizeActivationCode } from './devices.auth';
import { getGallery, markAttendance, formatTime, COOLDOWN_SECONDS } from './devices.service';
import { extractClientIp } from '../../utils/attendanceVerification';
import { logAction } from '../../utils/auditLog';

export const MAX_FRAME_BYTES = 1024 * 1024;
export const MAX_FRAMES = 3;

/** Settings the terminal reads at start-up (GET /me). */
const TERMINAL_SETTINGS = {
  framesPerAttempt: 3,
  minFrames: MIN_AGREEING_FRAMES,
  frameIntervalMs: 300,
  maxFrameBytes: MAX_FRAME_BYTES,
  imageWidth: 640,
  imageHeight: 480,
  jpegQuality: 90,
  cooldownSeconds: COOLDOWN_SECONDS,
  resultDisplaySeconds: 4,
  heartbeatSeconds: 60,
};

/* ─── POST /api/devices/activate ──────────────────────────────────────────── */

const ActivateSchema = z.object({
  activationCode: z.string().min(8).max(20),
  hardwareId: z.string().max(120).optional(),
  appVersion: z.string().max(40).optional(),
});

export async function activate(req: DeviceRequest, res: Response, next: NextFunction) {
  try {
    const { activationCode, hardwareId, appVersion } = ActivateSchema.parse(req.body);
    const codeHash = sha256(normalizeActivationCode(activationCode));
    const device = await prisma.attendanceDevice.findUnique({
      where: { activationCodeHash: codeHash },
      include: { officeLocation: { select: { name: true } }, org: { select: { name: true } } },
    });
    if (!device || device.status !== 'PENDING' || !device.activationExpiresAt || device.activationExpiresAt < new Date()) {
      throw new AppError(400, 'Activation code is invalid or has expired — ask your administrator for a new one.');
    }
    const secret = newDeviceSecret();
    // Conditional update: two terminals racing with the same code — only one wins.
    const { count } = await prisma.attendanceDevice.updateMany({
      where: { id: device.id, status: 'PENDING', activationCodeHash: codeHash },
      data: {
        status: 'ACTIVE', secretHash: sha256(secret), activationCodeHash: null, activationExpiresAt: null,
        hardwareId: hardwareId ?? null, appVersion: appVersion ?? null,
        lastSeenAt: new Date(), lastIp: extractClientIp(req),
      },
    });
    if (count !== 1) throw new AppError(409, 'This activation code was just used — ask your administrator for a new one.');
    logAction(device.createdBy, 'UPDATE', 'AttendanceDevice', device.id, { action: 'activate', hardwareId: hardwareId ?? null });
    res.json({
      deviceId: device.id,
      deviceSecret: secret, // shown exactly once; the server keeps only its hash
      name: device.name,
      office: device.officeLocation.name,
      organization: device.org.name,
    });
  } catch (err) { next(err); }
}

/* ─── GET /api/devices/me ─────────────────────────────────────────────────── */

export async function me(req: DeviceRequest, res: Response, next: NextFunction) {
  try {
    const device = await prisma.attendanceDevice.findUnique({
      where: { id: req.device!.id },
      include: { officeLocation: { select: { name: true, isActive: true } }, org: { select: { name: true, timezone: true } } },
    });
    if (!device) throw new AppError(404, 'Device not found');
    res.json({
      device: { id: device.id, name: device.name, status: device.status },
      organization: { name: device.org.name, timezone: device.org.timezone },
      office: { name: device.officeLocation.name, active: device.officeLocation.isActive },
      recognition: faceEngineStatus().state,
      serverTime: new Date().toISOString(),
      settings: TERMINAL_SETTINGS,
    });
  } catch (err) { next(err); }
}

/* ─── POST /api/devices/heartbeat ─────────────────────────────────────────── */

const HeartbeatSchema = z.object({
  appVersion: z.string().max(40).optional(),
  cameraOk: z.boolean().optional(),
  uptimeSeconds: z.number().int().nonnegative().max(10 ** 9).optional(),
  attemptsSinceStart: z.number().int().nonnegative().max(10 ** 9).optional(),
  lastError: z.string().max(300).optional(),
  cpuTempC: z.number().min(-50).max(150).optional(),
  memFreeMb: z.number().nonnegative().max(1e6).optional(),
  diskFreeMb: z.number().nonnegative().max(1e9).optional(),
}).strict();

export async function heartbeat(req: DeviceRequest, res: Response, next: NextFunction) {
  try {
    const health = HeartbeatSchema.parse(req.body ?? {});
    await prisma.attendanceDevice.update({
      where: { id: req.device!.id },
      data: {
        lastSeenAt: new Date(), lastIp: req.clientIp ?? null,
        lastHealth: { ...health, at: new Date().toISOString() } as Prisma.InputJsonValue,
        ...(health.appVersion ? { appVersion: health.appVersion } : {}),
      },
    });
    res.json({ ok: true, serverTime: new Date().toISOString(), recognition: faceEngineStatus().state });
  } catch (err) { next(err); }
}

/* ─── POST /api/devices/attendance ────────────────────────────────────────── */

const MESSAGES: Record<string, string> = {
  NO_FACE: 'No face found — look at the camera and try again.',
  MULTIPLE_FACES: 'More than one face — please come up one at a time.',
  FACE_TOO_SMALL: 'Please come closer to the camera.',
  BAD_IMAGE: 'The picture could not be read — please try again.',
  TOO_DARK: 'Too dark — please stand in better light.',
  TOO_BRIGHT: 'Too bright — please move away from the light.',
  NOT_ENOUGH_FRAMES: 'Please hold still and try again.',
  STATIC_IMAGE: 'Face not accepted — please try again in person.',
  UNKNOWN_FACE: "Face not recognised. If you haven't enrolled your Face ID, do it from the Attendance page.",
  AMBIGUOUS_MATCH: 'Could not confirm who you are — please look straight at the camera and try again.',
};

const IDEMPOTENCY_KEY = /^[A-Za-z0-9-]{8,64}$/;

interface Reply { status: number; body: Record<string, unknown> }

export async function attendance(req: DeviceRequest, res: Response, next: NextFunction) {
  const started = Date.now();
  const device = req.device!;
  const key = String(req.headers['idempotency-key'] || '');
  let eventId: string | null = null;

  try {
    if (!IDEMPOTENCY_KEY.test(key)) throw new AppError(400, 'Idempotency-Key header (8–64 letters, digits or dashes) is required.');

    // ── Duplicate / retried request? Return the first answer, never mark twice.
    const existing = await prisma.attendanceDeviceEvent.findUnique({ where: { deviceId_idempotencyKey: { deviceId: device.id, idempotencyKey: key } } });
    if (existing) return replay(existing, res);
    try {
      const ev = await prisma.attendanceDeviceEvent.create({ data: { orgId: device.orgId, deviceId: device.id, idempotencyKey: key, result: 'PROCESSING' } });
      eventId = ev.id;
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        const again = await prisma.attendanceDeviceEvent.findUnique({ where: { deviceId_idempotencyKey: { deviceId: device.id, idempotencyKey: key } } });
        if (again) return replay(again, res);
      }
      throw err;
    }

    const reply = await processAttempt(req);
    await finish(eventId, reply, started);
    res.status(reply.status).json(reply.body);
  } catch (err) {
    if (eventId) {
      const status = err instanceof AppError ? err.statusCode : 500;
      // Client errors are final; a server-side failure frees the key so the terminal's retry runs again.
      if (status < 500) await finish(eventId, { status, body: { result: 'REJECTED', message: (err as Error).message } }, started).catch(() => {});
      else await prisma.attendanceDeviceEvent.delete({ where: { id: eventId } }).catch(() => {});
    }
    next(err);
  }
}

function replay(ev: { result: string; responseBody: unknown; createdAt: Date }, res: Response) {
  if (ev.result === 'PROCESSING') {
    return res.status(409).json({ result: 'PROCESSING', message: 'Still working on this attempt — please wait.' });
  }
  const stored = (ev.responseBody || {}) as Partial<Reply>;
  return res.status(stored.status || 200).json({ ...(stored.body || { result: ev.result }), replayed: true });
}

async function finish(eventId: string, reply: Reply & { userId?: string | null; recordId?: string | null; distance?: number | null; second?: number | null }, started: number) {
  const round = (n: number | null | undefined) => (typeof n === 'number' && Number.isFinite(n) ? Number(n.toFixed(3)) : null);
  await prisma.attendanceDeviceEvent.update({
    where: { id: eventId },
    data: {
      result: String(reply.body.result || 'ERROR'),
      userId: reply.userId ?? null,
      recordId: reply.recordId ?? null,
      matchDistance: round(reply.distance),
      secondDistance: round(reply.second),
      responseBody: { status: reply.status, body: reply.body } as Prisma.InputJsonValue,
      durationMs: Date.now() - started,
    },
  });
}

async function processAttempt(req: DeviceRequest): Promise<Reply & { userId?: string | null; recordId?: string | null; distance?: number | null; second?: number | null }> {
  const device = req.device!;
  const files = ((req.files as Express.Multer.File[] | undefined) || []).filter(f => f.fieldname === 'frames');
  if (files.length === 0) throw new AppError(400, 'Send 2–3 JPEG frames in the "frames" field.');
  for (const f of files) {
    if (f.buffer.length < 4 || f.buffer[0] !== 0xff || f.buffer[1] !== 0xd8 || f.buffer[2] !== 0xff) {
      throw new AppError(400, 'Frames must be JPEG images.');
    }
  }
  const serverTime = new Date();
  const base = { serverTime: serverTime.toISOString() };

  const [org, policy, gallery] = await Promise.all([
    prisma.organization.findUnique({ where: { id: device.orgId }, select: { timezone: true } }),
    getOrCreateAttendancePolicy(device.orgId),
    getGallery(device.orgId),
  ]);

  let frames;
  try {
    frames = await analyzeFrames(files.map(f => f.buffer));
  } catch (err) {
    if (err instanceof FaceEngineBusyError) throw Object.assign(new AppError(503, err.message), { code: 'RECOGNITION_BUSY' });
    if (err instanceof FaceEngineUnavailableError) {
      console.error('[devices] face engine unavailable:', err.message);
      throw Object.assign(new AppError(503, 'Face recognition is temporarily unavailable — please try again shortly.'), { code: 'RECOGNITION_UNAVAILABLE' });
    }
    throw err;
  }

  // Liveness (approved design): at least MIN_AGREEING_FRAMES frames must agree on one person.
  const outcome = identify(frames, gallery, effectiveThreshold(policy.faceMatchThreshold), MIN_AGREEING_FRAMES);

  if (outcome.result !== 'MATCH') {
    const distance = 'distance' in outcome ? outcome.distance : null;
    const second = 'second' in outcome ? outcome.second : null;
    return { status: 200, body: { result: outcome.result, message: MESSAGES[outcome.result] || 'Please try again.', ...base }, distance, second };
  }

  const person = outcome.person;
  const firstName = person.name.split(/\s+/)[0] || person.name;
  const bestFrame = files[frames.findIndex(f => f.status === 'ok')] || files[0];
  const mark = await markAttendance({
    orgId: device.orgId, deviceId: device.id, officeLocationId: device.officeLocationId,
    userId: person.userId, ip: req.clientIp || '', faceDistance: outcome.distance,
    thumbnail: () => makeEvidenceThumbnail(bestFrame.buffer),
  });
  const employee = { displayName: person.name, employeeCode: person.employeeCode };
  const extra = { userId: person.userId, distance: outcome.distance, second: outcome.second };

  if (mark.result === 'NOT_PERMITTED') {
    return { status: 200, body: { result: 'NOT_PERMITTED', message: mark.reason, employee, ...base }, ...extra };
  }
  if (mark.result === 'ALREADY_RECORDED') {
    const when = mark.at ? ` at ${formatTime(mark.at, org?.timezone)}` : '';
    const what = mark.lastAction === 'CHECKED_OUT' ? 'checked out' : 'checked in';
    return { status: 200, body: { result: 'ALREADY_RECORDED', message: `${firstName}, you already ${what}${when}.`, employee, ...base }, ...extra };
  }
  const time = formatTime(mark.at, org?.timezone);
  const message = mark.result === 'CHECKED_IN' ? `Welcome, ${firstName} — checked in at ${time}` : `Goodbye, ${firstName} — checked out at ${time}`;
  return {
    status: 200,
    body: { result: mark.result, message, employee, at: mark.at.toISOString(), ...base },
    ...extra, recordId: mark.recordId,
  };
}

