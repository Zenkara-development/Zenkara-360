import { Router } from 'express';
import { authenticate, requireRole, ALL_USERS } from '../../../middleware/authenticate';
import * as c from './workReports.controller';

// Every signed-in staff role may write its own reports and see the people
// below it; who may read / review what is decided per record in the controller.
const router = Router();
router.use(authenticate);
router.use(requireRole(...ALL_USERS));

router.get('/mine',          c.listMine);
router.get('/mine/current',  c.getMineForPeriod);
router.put('/mine',          c.saveMine);
router.get('/team',          c.team);
router.get('/pending',       c.pending);
router.get('/:id',           c.getOne);
router.post('/:id/submit',   c.submit);
router.post('/:id/review',   c.review);

export { router as workReportsRouter };
