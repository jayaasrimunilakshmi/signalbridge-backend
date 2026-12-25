import { Router } from 'express';
import {
  createAssignment,
  listAssignments,
  updateAssignmentStatus,
} from '../controllers/assignmentController.js';
import { authenticate } from '../middleware/authenticate.js';
import { authorize, requireVerifiedResponder } from '../middleware/authorize.js';
import { validateBody } from '../middleware/validate.js';
import {
  createAssignmentSchema,
  updateAssignmentStatusSchema,
} from '../validators/assignmentValidators.js';

const router = Router();

router.use(authenticate);
router.get('/', authorize('volunteer', 'police', 'ambulance', 'rescue', 'admin'), listAssignments);
router.post('/', authorize('admin'), validateBody(createAssignmentSchema), createAssignment);
router.patch(
  '/:assignmentId/status',
  authorize('volunteer', 'police', 'ambulance', 'rescue', 'admin'),
  requireVerifiedResponder,
  validateBody(updateAssignmentStatusSchema),
  updateAssignmentStatus
);

export default router;
