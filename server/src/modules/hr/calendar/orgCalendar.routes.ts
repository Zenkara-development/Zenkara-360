import { Router } from 'express';
import { authenticate, requireRole, ALL_USERS, MANAGERS } from '../../../middleware/authenticate';
import { requireRoleOr } from '../../../middleware/requireAccess';
import * as c from './orgCalendar.controller';

// Everyone reads the calendar (the controller filters what each person sees);
// HR and the Admin put events on it. Holidays keep their own endpoints under
// /api/hr/attendance/holidays because attendance and payroll read them.
const router = Router();
router.use(authenticate);
router.use(requireRole(...ALL_USERS));

router.get('/',               c.feed);
router.get('/events/:id',     c.getEvent);
router.post('/events',        requireRoleOr(MANAGERS, 'hr.calendar.create'), c.createEvent);
router.put('/events/:id',     requireRoleOr(MANAGERS, 'hr.calendar.update'), c.updateEvent);
router.delete('/events/:id',  requireRoleOr(MANAGERS, 'hr.calendar.delete'), c.deleteEvent);

export { router as orgCalendarRouter };
