import { Router } from 'express';
import { getSyncMonitorAdmin, syncBatchHandler } from '../controllers/syncController.js';
import { authenticate } from '../middleware/authenticate.js';
import { authorize } from '../middleware/authorize.js';
import { validateBody } from '../middleware/validate.js';
import { syncBatchSchema } from '../validators/syncValidators.js';

const router = Router();

router.use(authenticate);
router.post(
  '/batch',
  authorize('citizen', 'volunteer', 'police', 'ambulance', 'rescue', 'admin'),
  validateBody(syncBatchSchema),
  syncBatchHandler
);
router.get('/monitor', authorize('admin'), getSyncMonitorAdmin);

export default router;
