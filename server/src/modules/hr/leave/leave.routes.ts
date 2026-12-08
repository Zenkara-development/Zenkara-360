import { Router } from 'express';
import { authenticate, requireRole, ALL_USERS, MANAGERS } from '../../../middleware/authenticate';
import { requireRoleOr } from '../../../middleware/requireAccess';
import multer from 'multer';
import { assertUploadAllowed, MAX_UPLOAD_BYTES } from '../../../utils/uploadPolicy';
import * as c from './leave.controller';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES },
  fileFilter: (_req, file, cb) => { try { assertUploadAllowed(file.originalname); cb(null, true); } catch (err) { cb(err as Error); } },
});

const router = Router();
router.use(authenticate);

// Leave types — readable by everyone (needed for the "apply" dropdown), writable by managers only.
router.get('/types',          requireRole(...ALL_USERS), c.listLeaveTypes);
router.post('/types',         requireRoleOr(MANAGERS, 'hr.leave.update'),  c.createLeaveType);
router.patch('/types/:id',    requireRoleOr(MANAGERS, 'hr.leave.update'),  c.updateLeaveType);
router.delete('/types/:id',   requireRoleOr(MANAGERS, 'hr.leave.update'),  c.deleteLeaveType);

router.get('/approvers',      requireRole(...ALL_USERS), c.listApprovers);
router.get('/balance',        requireRole(...ALL_USERS), c.myBalance);
router.post('/balances/adjust', requireRoleOr(MANAGERS, 'hr.leave.update'), c.adjustBalance);

// Admin leave control
router.post('/requests/on-behalf',        requireRoleOr(MANAGERS, 'hr.leave.update'), c.applyOnBehalf);
router.patch('/requests/:id',             requireRoleOr(MANAGERS, 'hr.leave.update'), c.modifyRequest);
router.post('/requests/:id/admin-cancel', requireRoleOr(MANAGERS, 'hr.leave.update'), c.adminCancel);
router.post('/encash',                    requireRoleOr(MANAGERS, 'hr.leave.update'), c.encash);
router.post('/convert',                   requireRoleOr(MANAGERS, 'hr.leave.update'), c.convertAttendanceToLeave);

router.get('/requests',           requireRole(...ALL_USERS), c.listRequests);
router.post('/requests',          requireRole(...ALL_USERS), c.createRequest);
router.post('/requests/:id/cancel',  requireRole(...ALL_USERS), c.cancelRequest);
// Reporting-line check (manager above, or HR/Admin; never self) is in the controller.
router.patch('/requests/:id/approve', requireRole(...ALL_USERS), c.approveRequest);
router.patch('/requests/:id/reject',  requireRole(...ALL_USERS), c.rejectRequest);

// Cancelling approved leave, and supporting documents — access checked in the controller.
router.post('/requests/:id/request-cancel',   requireRole(...ALL_USERS), c.requestCancel);
router.post('/requests/:id/cancel-decision',  requireRole(...ALL_USERS), c.decideCancel);
router.get('/requests/:id/documents',         requireRole(...ALL_USERS), c.listDocuments);
router.post('/requests/:id/documents',        requireRole(...ALL_USERS), upload.single('file'), c.uploadDocument);
router.get('/requests/:id/documents/:docId/download', requireRole(...ALL_USERS), c.downloadDocument);

export { router as leaveRouter };
