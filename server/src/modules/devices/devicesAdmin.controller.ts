/**
 * Managers register and manage their organization's attendance terminals.
 * Mounted at /api/devices/admin behind the normal staff login
 * (authenticate + requireRole(...MANAGERS)). Everything is scoped by the
 * caller's org. Device secrets are never returned — only a one-time
 * activation code when a terminal is registered or reset.
 */
import { Response, NextFunction } from 'express';
import { z } from 'zod';
import { prisma } from '../../utils/prisma';
import { AuthRequest } from '../../middleware/authenticate';
import { AppError } from '../../middleware/errorHandler';
import { logAction } from '../../utils/auditLog';
import { newActivationCode, normalizeActivationCode, sha256, ACTIVATION_TTL_MS } from './devices.auth';
import { faceEngineStatus } from '../../utils/faceRecognition';

const ONLINE_WINDOW_MS = 3 * 60 * 1000;

const deviceSelect = {
  id: true, name: true, status: true, officeLocationId: true, hardwareId: true, appVersion: true,
  lastSeenAt: true, lastIp: true, lastHealth: true, activationExpiresAt: true, createdAt: true, updatedAt: true,
  officeLocation: { select: { id: true, name: true } },
} as const;

function present<T extends { lastSeenAt: Date | null; status: string }>(d: T) {
  return { ...d, online: d.status === 'ACTIVE' && !!d.lastSeenAt && Date.now() - d.lastSeenAt.getTime() < ONLINE_WINDOW_MS };
}

async function assertOffice(orgId: string, officeLocationId: string) {
  const office = await prisma.officeLocation.findFirst({ where: { id: officeLocationId, orgId }, select: { id: true } });
  if (!office) throw new AppError(400, 'Office location not found in your organization');
}

async function findDevice(orgId: string, id: string) {
  const d = await prisma.attendanceDevice.findFirst({ where: { id, orgId }, select: { id: true, status: true, secretHash: true } });
  if (!d) throw new AppError(404, 'Terminal not found');
  return d;
}

function issueCode() {
  const code = newActivationCode();
  return { code, data: { activationCodeHash: sha256(normalizeActivationCode(code)), activationExpiresAt: new Date(Date.now() + ACTIVATION_TTL_MS) } };
}

/** GET /api/devices/admin */
export async function list(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const devices = await prisma.attendanceDevice.findMany({ where: { orgId: req.user!.orgId }, select: deviceSelect, orderBy: { createdAt: 'asc' } });
    res.json({ devices: devices.map(present), recognition: faceEngineStatus() });
  } catch (err) { next(err); }
}

const CreateSchema = z.object({ name: z.string().trim().min(1).max(80), officeLocationId: z.string().min(1) });

/** POST /api/devices/admin — returns the activation code ONCE. */
export async function create(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const { name, officeLocationId } = CreateSchema.parse(req.body);
    await assertOffice(orgId, officeLocationId);
    const { code, data } = issueCode();
    const device = await prisma.attendanceDevice.create({
      data: { orgId, officeLocationId, name, status: 'PENDING', createdBy: req.user!.id, ...data },
      select: deviceSelect,
    });
    logAction(req.user!.id, 'CREATE', 'AttendanceDevice', device.id, { name, officeLocationId });
    res.status(201).json({ device: present(device), activationCode: code, activationExpiresAt: data.activationExpiresAt });
  } catch (err) { next(err); }
}

const UpdateSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  officeLocationId: z.string().min(1).optional(),
  enabled: z.boolean().optional(),
});

/** PATCH /api/devices/admin/:id — rename, move office, enable/disable. */
export async function update(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const body = UpdateSchema.parse(req.body);
    const current = await findDevice(orgId, req.params.id);
    if (body.officeLocationId) await assertOffice(orgId, body.officeLocationId);
    let status: string | undefined;
    if (body.enabled === false) status = 'DISABLED';
    if (body.enabled === true && current.status === 'DISABLED') status = current.secretHash ? 'ACTIVE' : 'PENDING';
    await prisma.attendanceDevice.updateMany({
      where: { id: current.id, orgId },
      data: { ...(body.name ? { name: body.name } : {}), ...(body.officeLocationId ? { officeLocationId: body.officeLocationId } : {}), ...(status ? { status } : {}) },
    });
    logAction(req.user!.id, 'UPDATE', 'AttendanceDevice', current.id, body);
    const device = await prisma.attendanceDevice.findFirst({ where: { id: current.id, orgId }, select: deviceSelect });
    res.json({ device: device && present(device) });
  } catch (err) { next(err); }
}

/** POST /api/devices/admin/:id/reset — revokes the current secret, issues a new activation code. */
export async function reset(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const current = await findDevice(orgId, req.params.id);
    const { code, data } = issueCode();
    await prisma.attendanceDevice.updateMany({ where: { id: current.id, orgId }, data: { status: 'PENDING', secretHash: null, ...data } });
    logAction(req.user!.id, 'UPDATE', 'AttendanceDevice', current.id, { action: 'reset' });
    const device = await prisma.attendanceDevice.findFirst({ where: { id: current.id, orgId }, select: deviceSelect });
    res.json({ device: device && present(device), activationCode: code, activationExpiresAt: data.activationExpiresAt });
  } catch (err) { next(err); }
}

/** DELETE /api/devices/admin/:id — removes the terminal (its attempt log goes with it). */
export async function remove(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const current = await findDevice(orgId, req.params.id);
    await prisma.attendanceDevice.deleteMany({ where: { id: current.id, orgId } });
    logAction(req.user!.id, 'DELETE', 'AttendanceDevice', current.id, {});
    res.json({ ok: true });
  } catch (err) { next(err); }
}

/** GET /api/devices/admin/:id/events?limit=50 — recent attempts (no images, no biometric data). */
export async function events(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const orgId = req.user!.orgId;
    const current = await findDevice(orgId, req.params.id);
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    const rows = await prisma.attendanceDeviceEvent.findMany({
      where: { deviceId: current.id, orgId },
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: { id: true, result: true, userId: true, recordId: true, matchDistance: true, secondDistance: true, durationMs: true, createdAt: true },
    });
    const userIds = [...new Set(rows.map(r => r.userId).filter((x): x is string => !!x))];
    const users = userIds.length ? await prisma.user.findMany({ where: { id: { in: userIds }, orgId }, select: { id: true, name: true } }) : [];
    const names = new Map(users.map(u => [u.id, u.name]));
    res.json({ events: rows.map(r => ({ ...r, userName: r.userId ? names.get(r.userId) ?? null : null })) });
  } catch (err) { next(err); }
}
