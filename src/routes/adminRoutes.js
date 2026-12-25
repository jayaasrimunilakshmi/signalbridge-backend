import { Router } from 'express';
import { listUsersAdmin, updateUserStatusAdmin } from '../controllers/userController.js';
import { getActivityLogsAdmin, getAdminAnalytics } from '../controllers/analyticsController.js';
import { authenticate } from '../middleware/authenticate.js';
import { authorize } from '../middleware/authorize.js';
import { validateBody } from '../middleware/validate.js';
import { updateUserStatusSchema } from '../validators/adminValidators.js';
import { getAwsStatus } from '../config/aws.js';
import { getDevEmailOutbox } from '../services/emailService.js';

const router = Router();

router.use(authenticate, authorize('admin'));

router.get('/users', listUsersAdmin);
router.patch('/users/:id/status', validateBody(updateUserStatusSchema), updateUserStatusAdmin);
router.get('/overview', getAdminAnalytics);
router.get('/logs', getActivityLogsAdmin);
router.get('/aws-status', (req, res) => {
  res.status(200).json({
    success: true,
    data: {
      aws: getAwsStatus(),
      devEmailOutboxCount: process.env.NODE_ENV !== 'production' ? getDevEmailOutbox().length : 0,
    },
  });
});

export default router;
