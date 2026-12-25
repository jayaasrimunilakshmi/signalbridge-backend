import { Router } from 'express';
import {
  getActivityLogsAdmin,
  getAdminAnalytics,
  getPredictionsAdmin,
  getPublicAnalytics,
} from '../controllers/analyticsController.js';
import { authenticate } from '../middleware/authenticate.js';
import { authorize } from '../middleware/authorize.js';

const router = Router();

router.get('/public', getPublicAnalytics);

router.use(authenticate, authorize('admin'));
router.get('/admin', getAdminAnalytics);
router.get('/logs', getActivityLogsAdmin);
router.get('/predictions', getPredictionsAdmin);

export default router;
