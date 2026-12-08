import { Router } from 'express';
import { authenticate, requireRole, ALL_USERS, MANAGERS } from '../../../middleware/authenticate';
import { requireRoleOr } from '../../../middleware/requireAccess';
import * as c from './orgStructure.controller';
import * as d from './designations.controller';

const router = Router();
router.use(authenticate);

// Departments
router.get('/departments',            requireRole(...ALL_USERS), c.listDepartments);
router.get('/departments/tree',       requireRole(...ALL_USERS), c.departmentTree);
router.post('/departments',           requireRoleOr(MANAGERS, 'hr.department.create'),  c.createDepartment);
router.patch('/departments/:id',      requireRoleOr(MANAGERS, 'hr.department.update'),  c.updateDepartment);
router.delete('/departments/:id',     requireRoleOr(MANAGERS, 'hr.department.delete'),  c.deleteDepartment);

// Teams
router.get('/teams',                          requireRole(...ALL_USERS), c.listTeams);
router.post('/teams',                         requireRoleOr(MANAGERS, 'hr.team.create'),  c.createTeam);
router.patch('/teams/:id',                    requireRoleOr(MANAGERS, 'hr.team.update'),  c.updateTeam);
router.delete('/teams/:id',                   requireRoleOr(MANAGERS, 'hr.team.delete'),  c.deleteTeam);
router.post('/teams/:id/members',             requireRoleOr(MANAGERS, 'hr.team.update'),  c.addTeamMember);
router.delete('/teams/:id/members/:employeeId', requireRoleOr(MANAGERS, 'hr.team.update'), c.removeTeamMember);

// Locations
router.get('/locations',          requireRole(...ALL_USERS), c.listLocations);
router.post('/locations',         requireRoleOr(MANAGERS, 'hr.location.create'),  c.createLocation);
router.patch('/locations/:id',    requireRoleOr(MANAGERS, 'hr.location.update'),  c.updateLocation);
router.delete('/locations/:id',   requireRoleOr(MANAGERS, 'hr.location.delete'),  c.deleteLocation);

// Designation ladder (CEO → CTO → HR Manager → … → Team Member). Editing a
// rung at or above your own level is refused inside the handlers.
router.get('/designations',         requireRole(...ALL_USERS), d.listDesignations);
router.post('/designations',        requireRoleOr(MANAGERS, 'hr.department.update'), d.createDesignation);
router.patch('/designations/:id',   requireRoleOr(MANAGERS, 'hr.department.update'), d.updateDesignation);
router.delete('/designations/:id',  requireRoleOr(MANAGERS, 'hr.department.update'), d.deleteDesignation);

export { router as orgStructureRouter };
