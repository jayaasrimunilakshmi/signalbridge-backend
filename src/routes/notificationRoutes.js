import { Router } from 'express';
import {
  acknowledgeNotification,
  listMyNotifications,
  listNotificationsAuditAdmin,
  markNotificationDelivered,
} from '../controllers/notificationController.js';
import { authenticate } from '../middleware/authenticate.js';
import { authorize } from '../middleware/authorize.js';

const router = Router();

router.use(authenticate);
router.get('/', listMyNotifications);
router.get('/audit', authorize('admin'), listNotificationsAuditAdmin);
router.patch('/:notificationId/delivered', markNotificationDelivered);
router.patch('/:notificationId/acknowledge', acknowledgeNotification);

export default router;
