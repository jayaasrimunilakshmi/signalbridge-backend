import { Router } from 'express';
import {
  createResourceHandler,
  getResourceIntelligenceHandler,
  listAllResources,
  listPublicResources,
  updateResourceHandler,
  verifyResourceHandler,
} from '../controllers/resourceController.js';
import { authenticate } from '../middleware/authenticate.js';
import { authorize, requireVerifiedVolunteer } from '../middleware/authorize.js';
import { validateBody, validateQuery } from '../middleware/validate.js';
import {
  createResourceSchema,
  listResourcesQuerySchema,
  updateResourceSchema,
  verifyResourceSchema,
} from '../validators/resourceValidators.js';

const router = Router();

// Public verified resources endpoint
router.get('/public', validateQuery(listResourcesQuerySchema), listPublicResources);

// Protected resource management endpoints
router.use(authenticate);
router.get('/intelligence', authorize('admin'), getResourceIntelligenceHandler);
router.get('/', authorize('volunteer', 'admin'), validateQuery(listResourcesQuerySchema), listAllResources);
router.post(
  '/',
  authorize('volunteer', 'admin'),
  requireVerifiedVolunteer,
  validateBody(createResourceSchema),
  createResourceHandler
);
router.patch(
  '/:resourceId',
  authorize('volunteer', 'admin'),
  validateBody(updateResourceSchema),
  updateResourceHandler
);
router.patch(
  '/:resourceId/verify',
  authorize('admin'),
  validateBody(verifyResourceSchema),
  verifyResourceHandler
);

export default router;
