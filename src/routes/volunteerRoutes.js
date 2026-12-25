import { Router } from 'express';
import {
  getPublicVolunteerSummary,
  getSmartDispatchHandler,
  getVolunteerDashboardSummary,
  listVolunteersAdmin,
  verifyVolunteerAdmin,
} from '../controllers/volunteerController.js';
import { authenticate } from '../middleware/authenticate.js';
import { authorize } from '../middleware/authorize.js';
import { validateBody } from '../middleware/validate.js';
import { updateVolunteerVerificationSchema } from '../validators/adminValidators.js';

const router = Router();

router.get('/public-summary', getPublicVolunteerSummary);

router.use(authenticate);
router.get('/dashboard', authorize('volunteer', 'police', 'ambulance', 'rescue'), getVolunteerDashboardSummary);
router.get('/smart-dispatch', authorize('admin'), getSmartDispatchHandler);
router.get('/', authorize('admin'), listVolunteersAdmin);
router.patch(
  '/:id/verify',
  authorize('admin'),
  validateBody(updateVolunteerVerificationSchema),
  verifyVolunteerAdmin
);

export default router;
