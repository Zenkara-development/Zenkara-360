/**
 * Attendance-terminal authentication.
 *
 * A terminal never holds a user login or an admin credential. It is
 * registered by a manager (gets a one-time activation code), activates once
 * (exchanges the code for its own random secret) and from then on sends
 *     Authorization: Device <deviceId>.<deviceSecret>
 * Only the SHA-256 of the secret is stored. The "Device" scheme is distinct
 * from "Bearer", so staff/portal JWTs can never pass here and a device
 * secret can never pass the staff `authenticate` middleware.
 *
 * Organization and office are taken from the device row — nothing the
 * terminal sends can choose them.
 */
import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { prisma } from '../../utils/prisma';
import { AppError } from '../../middleware/errorHandler';
import { extractClientIp } from '../../utils/attendanceVerification';

export interface DeviceContext {
  id: string;
  orgId: string;
  officeLocationId: string;
  name: string;
}
export interface DeviceRequest extends Request { device?: DeviceContext; clientIp?: string }

export { sha256, newDeviceSecret, newActivationCode, normalizeActivationCode, ACTIVATION_TTL_MS } from './devices.codes';
import { sha256 } from './devices.codes';

function deviceError(status: number, message: string, code: string) {
  const err = new AppError(status, message);
  (err as any).code = code;
  return err;
}

const SEEN_WRITE_INTERVAL_MS = 60_000;

export async function authenticateDevice(req: DeviceRequest, _res: Response, next: NextFunction) {
  try {
    const header = req.headers.authorization || '';
    const m = /^Device ([A-Za-z0-9_-]{8,40})\.([A-Za-z0-9_-]{20,128})$/.exec(header.trim());
    if (!m) throw deviceError(401, 'Device credentials required', 'DEVICE_AUTH_REQUIRED');
    const [, id, secret] = m;
    const device = await prisma.attendanceDevice.findUnique({ where: { id } });
    const given = Buffer.from(sha256(secret), 'hex');
    const stored = device?.secretHash ? Buffer.from(device.secretHash, 'hex') : Buffer.alloc(32);
    const valid = !!device?.secretHash && given.length === stored.length && crypto.timingSafeEqual(given, stored);
    if (!device || !valid) throw deviceError(401, 'Device not recognised — activate it again', 'DEVICE_AUTH_INVALID');
    if (device.status !== 'ACTIVE') throw deviceError(403, 'This terminal has been disabled — contact your administrator', 'DEVICE_DISABLED');

    const ip = extractClientIp(req);
    req.device = { id: device.id, orgId: device.orgId, officeLocationId: device.officeLocationId, name: device.name };
    req.clientIp = ip;

    if (!device.lastSeenAt || Date.now() - device.lastSeenAt.getTime() > SEEN_WRITE_INTERVAL_MS || device.lastIp !== ip) {
      prisma.attendanceDevice.update({ where: { id: device.id }, data: { lastSeenAt: new Date(), lastIp: ip } }).catch(() => {});
    }
    next();
  } catch (err) { next(err); }
}
