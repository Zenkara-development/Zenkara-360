import { Router } from 'express';
import { authenticate, requireRole, ALL_USERS, MANAGERS, ADMIN } from '../../../middleware/authenticate';
import { requireRoleOr } from '../../../middleware/requireAccess';
import * as c from './attendance.controller';
import * as a from './attendanceAdmin.controller';
import * as r from './attendanceRequests.controller';
import * as f from './attendanceFace.controller';
import * as g from './attendanceGeofence.controller';
import { isFaceReviewer } from '../../../utils/faceReenrollment';
import { AppError } from '../../../middleware/errorHandler';
import type { Response, NextFunction } from 'express';
import type { AuthRequest } from '../../../middleware/authenticate';

/** Super Admin or HR — the people who decide Face ID re-enrolments. */
const requireFaceReviewer = (req: AuthRequest, _res: Response, next: NextFunction) => {
  if (!req.user) return next(new AppError(401, 'Authentication required'));
  isFaceReviewer(req.user.id, req.user.orgId)
    .then(ok => next(ok ? undefined : new AppError(403, 'Only HR or an admin can review Face ID re-enrolments')))
    .catch(next);
};

const router = Router();
router.use(authenticate);

// Self-service — every staff role, including EMPLOYEE, marks their own attendance.
router.post('/check-in',  requireRole(...ALL_USERS), c.checkIn);
router.post('/check-out', requireRole(...ALL_USERS), c.checkOut);
router.get('/me',         requireRole(...ALL_USERS), c.myAttendance);
router.post('/heartbeat', requireRole(...ALL_USERS), c.heartbeat);

// Geofence status for the caller. GET answers from what the server already
// knows (no GPS prompt); POST evaluates a fix the browser just obtained.
router.get('/my-location',  requireRole(...ALL_USERS), g.myLocation);
router.post('/my-location', requireRole(...ALL_USERS), g.reportMyLocation);

// Face verification — policy is readable by everyone (the check-in UI needs
// it), editable by managers; enrolment is self-service, reset is self or manager.
router.get('/policy',            requireRole(...ALL_USERS), c.getPolicy);
router.patch('/policy',          requireRoleOr(MANAGERS, 'hr.attendance.update'),  c.updatePolicy);
router.post('/face/enrol',       requireRole(...ALL_USERS), c.enrolFace);
// Removing a Face ID is a Super Admin action — an employee may not delete
// their own, and a manager may not reset someone else's around the
// re-enrolment approval policy.
router.delete('/face/me',        requireRole(...ADMIN),    c.deleteMyFace);
router.get('/face',              requireRoleOr(MANAGERS, 'hr.attendance.update'),  c.listEnrollments);
router.delete('/face/:userId',   requireRole(...ADMIN),    c.deleteUserFace);

// Face ID re-enrolment — the employee asks, a Super Admin or HR decides.
// The employee's own status and submission are open to every staff role;
// reviewing, approving and rejecting need the Super Admin or HR (see
// faceReviewerIds in utils/faceReenrollment.ts). Nobody but a Super Admin
// approves their own new face (checked in the controller).
router.get('/face/reenroll/me',                    requireRole(...ALL_USERS), f.myReenrollment);
router.post('/face/reenroll',                      requireRole(...ALL_USERS), f.submitReenrollment);
router.get('/face/reenroll/requests',              requireFaceReviewer, f.listReenrollmentRequests);
router.get('/face/reenroll/requests/:id',          requireFaceReviewer, f.getReenrollmentRequest);
router.post('/face/reenroll/requests/:id/approve', requireFaceReviewer, f.approveReenrollment);
router.post('/face/reenroll/requests/:id/reject',  requireFaceReviewer, f.rejectReenrollment);

// Policy engine: groups, holidays, register, corrections (see attendanceAdmin.controller.ts)
router.get('/policy-groups',          requireRoleOr(MANAGERS, 'hr.attendance.read'),  a.listGroups);
router.post('/policy-groups',         requireRoleOr(MANAGERS, 'hr.attendance.update'),  a.saveGroup);
router.put('/policy-groups/:id',      requireRoleOr(MANAGERS, 'hr.attendance.update'),  a.saveGroup);
router.delete('/policy-groups/:id',   requireRoleOr(MANAGERS, 'hr.attendance.update'),  a.deleteGroup);
router.get('/my-policy',              requireRole(...ALL_USERS), a.myPolicy);
router.get('/holidays',               requireRole(...ALL_USERS), a.listHolidays);
router.post('/holidays',              requireRoleOr(MANAGERS, 'hr.attendance.update'),  a.saveHoliday);
router.post('/holidays/bulk',         requireRoleOr(MANAGERS, 'hr.attendance.update'),  a.bulkHolidays);
router.put('/holidays/:id',           requireRoleOr(MANAGERS, 'hr.attendance.update'),  a.saveHoliday);
router.delete('/holidays/:id',        requireRoleOr(MANAGERS, 'hr.attendance.update'),  a.deleteHoliday);
router.get('/register',               requireRole(...ALL_USERS), a.register);
router.get('/summary',                requireRole(...ALL_USERS), a.summary);
router.post('/days',                  requireRoleOr(MANAGERS, 'hr.attendance.update'),  a.markDay);
router.delete('/days/:userId/:date',  requireRoleOr(MANAGERS, 'hr.attendance.update'),  a.resetDay);
router.get('/audit',                  requireRole(...ALL_USERS), a.auditHistory);

// Missed punch / WFH / on-duty requests — anyone raises, the reporting line decides (checked in the controller).
router.get('/requests',              requireRole(...ALL_USERS), r.listRequests);
router.post('/requests',             requireRole(...ALL_USERS), r.createRequest);
router.post('/requests/:id/cancel',  requireRole(...ALL_USERS), r.cancelRequest);
router.post('/requests/:id/decide',  requireRole(...ALL_USERS), r.decideRequest);

// Manager views — /today is org-wide for HR/admins, your reports for anyone with a team.
router.get('/today',      requireRole(...ALL_USERS), c.todayStatus);
router.get('/live',           requireRoleOr(MANAGERS, 'hr.attendance.update'), c.liveLocations);
router.get('/trail/:userId',  requireRoleOr(MANAGERS, 'hr.attendance.update'), c.locationTrail);
router.post('/locate/:userId', requireRoleOr(MANAGERS, 'hr.attendance.update'), c.requestLocate);
router.get('/',           requireRoleOr(MANAGERS, 'hr.attendance.read'), c.listAttendance);
router.post('/manual',    requireRoleOr(MANAGERS, 'hr.attendance.update'), c.manualEntry);

// Office locations (admin config)
router.get('/my-ip',                   requireRoleOr(MANAGERS, 'hr.attendance.read'), c.myIp);
router.get('/my-host',                 requireRoleOr(MANAGERS, 'hr.attendance.read'), c.myHost);
router.get('/check-host',              requireRoleOr(MANAGERS, 'hr.attendance.read'), c.checkHost);
router.get('/office-locations',        requireRoleOr(MANAGERS, 'hr.attendance.read'), c.listOfficeLocations);
router.post('/office-locations',       requireRoleOr(MANAGERS, 'hr.attendance.update'), c.createOfficeLocation);
router.patch('/office-locations/:id',  requireRoleOr(MANAGERS, 'hr.attendance.update'), c.updateOfficeLocation);
router.delete('/office-locations/:id', requireRoleOr(MANAGERS, 'hr.attendance.update'), c.deleteOfficeLocation);
// Boundary crossings and who is inside where. The literal path comes first
// so it can never be mistaken for an office id.
//
// The route is open to every staff role because a TEAM LEAD may review the
// movements of their own team; the controller decides what each caller may
// actually see (see reviewScope()).
router.get('/office-map',                 requireRole(...ALL_USERS), g.officeMap);
router.get('/office-locations/presence',   requireRole(...ALL_USERS), g.officePresence);
router.get('/office-locations/:id/events', requireRole(...ALL_USERS), g.officeEvents);
// Address search for the geofence map editor.
router.get('/geocode',                 requireRoleOr(MANAGERS, 'hr.attendance.update'), g.searchAddress);

export { router as attendanceRouter };
