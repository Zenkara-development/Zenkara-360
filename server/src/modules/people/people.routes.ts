import { Router } from 'express';
import { authenticate, requireRole, ALL_USERS, MANAGERS } from '../../middleware/authenticate';
import { requireRoleOr } from '../../middleware/requireAccess';
import * as c from './people.controller';

const router = Router();
router.use(authenticate);

// Reading the directory is open to every role — scopedWhere() narrows it to
// what the caller may actually see, so an EMPLOYEE gets themselves and a
// manager gets their reports, without either being blocked at the route.
router.get('/',        requireRole(...ALL_USERS), c.list);
router.get('/stats',   requireRole(...ALL_USERS), c.stats);

// Adding people and managing their access is a manager action.
router.post('/',                  requireRoleOr(MANAGERS, 'hr.employee.create'), c.create);
// People is the HR module: only HR and the Super Admin give, take away or
// change logins here (an hr.* key, so IT / Sales managers don't pass by role).
router.post('/:id/grant-login',   requireRoleOr(MANAGERS, 'hr.employee.update'), c.grantLogin);
router.post('/:id/revoke-login',  requireRoleOr(MANAGERS, 'hr.employee.update'), c.revokeLogin);
router.post('/:id/role',          requireRoleOr(MANAGERS, 'hr.employee.update'), c.assignRole);
router.post('/repair-unlinked',   requireRoleOr(MANAGERS, 'hr.employee.update'), c.repairUnlinked);

export { router as peopleRouter };
