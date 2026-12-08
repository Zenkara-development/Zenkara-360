/**
 * /api/devices — attendance terminals (Raspberry Pi face kiosks).
 *
 *   Terminal-facing (Device credentials, see devices.auth.ts):
 *     POST /activate          one-time activation code → device secret (rate-limited)
 *     GET  /me                identity + terminal settings
 *     POST /heartbeat         health report
 *     POST /attendance        multipart "frames" (2–3 JPEGs) + Idempotency-Key
 *
 *   Manager-facing (normal staff login, MANAGERS):
 *     GET/POST /admin, PATCH/DELETE /admin/:id, POST /admin/:id/reset, GET /admin/:id/events
 *
 * Nothing here touches the existing browser face flow
 * (/api/hr/attendance/check-in, /face/enrol, …).
 */
import { Router } from 'express';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import { authenticate, requireRole, MANAGERS } from '../../middleware/authenticate';
import { authenticateDevice, DeviceRequest } from './devices.auth';
import * as c from './devices.controller';
import * as a from './devicesAdmin.controller';

const isProd = process.env.NODE_ENV === 'production';

const upload = multer({
  storage: multer.memoryStorage(), // frames are never written to disk
  limits: { fileSize: c.MAX_FRAME_BYTES, files: c.MAX_FRAMES, fields: 5 },
  fileFilter: (_req, file, cb) => {
    if (file.fieldname !== 'frames') return cb(Object.assign(new Error('Unexpected file field — use "frames".'), { name: 'MulterError', code: 'LIMIT_UNEXPECTED_FILE' }));
    if (!/^image\/jpe?g$/i.test(file.mimetype)) return cb(Object.assign(new Error('Frames must be JPEG images.'), { name: 'MulterError', code: 'BAD_TYPE' }));
    cb(null, true);
  },
});

/** Guessing activation codes: 10 tries per 15 minutes per IP. */
const activateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 10, standardHeaders: true, legacyHeaders: false,
  message: { error: 'Too many activation attempts — wait 15 minutes.' },
  skip: () => !isProd,
});

/** Per terminal: a person every 2 s is already far more than a real queue. */
const attemptLimiter = rateLimit({
  windowMs: 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => (req as DeviceRequest).device?.id || req.ip || 'unknown',
  message: { result: 'RATE_LIMITED', error: 'Too many attempts from this terminal — slow down.' },
  skip: () => !isProd,
});

export const devicesRouter = Router();

// Manager endpoints first, so "/admin" is never treated as a terminal request.
const admin = Router();
admin.use(authenticate);
admin.get('/',            requireRole(...MANAGERS), a.list);
admin.post('/',           requireRole(...MANAGERS), a.create);
admin.patch('/:id',       requireRole(...MANAGERS), a.update);
admin.delete('/:id',      requireRole(...MANAGERS), a.remove);
admin.post('/:id/reset',  requireRole(...MANAGERS), a.reset);
admin.get('/:id/events',  requireRole(...MANAGERS), a.events);
devicesRouter.use('/admin', admin);

devicesRouter.post('/activate',   activateLimiter, c.activate);
devicesRouter.get('/me',          authenticateDevice, c.me);
devicesRouter.post('/heartbeat',  authenticateDevice, c.heartbeat);
devicesRouter.post('/attendance', authenticateDevice, attemptLimiter, upload.array('frames', c.MAX_FRAMES), c.attendance);
