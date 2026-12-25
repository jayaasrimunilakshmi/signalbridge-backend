import { Router } from 'express';
import {
  createAlertAdmin,
  createAlertSchema,
  deactivateAlertAdmin,
  listPublicAlerts,
} from '../controllers/alertController.js';
import { authenticate } from '../middleware/authenticate.js';
import { authorize } from '../middleware/authorize.js';
import { validateBody } from '../middleware/validate.js';

const router = Router();

router.get('/public', listPublicAlerts);

router.use(authenticate, authorize('admin'));
router.post('/', validateBody(createAlertSchema), createAlertAdmin);
router.patch('/:alertId/deactivate', deactivateAlertAdmin);

export default router;
