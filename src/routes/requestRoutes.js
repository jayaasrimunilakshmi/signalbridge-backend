import { Router } from 'express';
import {
  acceptIncidentHandler,
  cancelRequest,
  confirmResolvedHandler,
  createRequest,
  escalateIncidentHandler,
  getAttachmentDownload,
  getAttachmentPresign,
  getCitizenSummary,
  getRequest,
  listRequests,
  serveLocalAttachment,
  updateRequest,
  uploadLocalAttachment,
  verifyRequest,
} from '../controllers/requestController.js';
import { authenticate } from '../middleware/authenticate.js';
import { authorize, requireVerifiedResponder } from '../middleware/authorize.js';
import { validateBody, validateQuery } from '../middleware/validate.js';
import {
  createRequestSchema,
  listRequestsQuerySchema,
  presignAttachmentSchema,
  updateRequestSchema,
  verifyRequestSchema,
} from '../validators/requestValidators.js';
import { scanAndEscalateOverdueIncidents } from '../services/escalationService.js';
import { asyncHandler } from '../utils/AppError.js';

const router = Router();

router.use(authenticate);

// Local attachment fallback download route (authenticated & ownership-checked)
router.get('/attachments/local-file', serveLocalAttachment);
router.get('/citizen-summary', authorize('citizen'), getCitizenSummary);

router.post(
  '/escalation-sweep',
  authorize('admin'),
  asyncHandler(async (req, res) => {
    const escalatedIds = await scanAndEscalateOverdueIncidents();
    res.status(200).json({
      success: true,
      data: { escalatedCount: escalatedIds.length, escalatedIds },
    });
  })
);

router.post(
  '/',
  authorize('citizen', 'volunteer', 'police', 'ambulance', 'rescue', 'admin'),
  validateBody(createRequestSchema),
  createRequest
);
router.get('/', validateQuery(listRequestsQuerySchema), listRequests);
router.get('/:requestId', getRequest);
router.patch('/:requestId', authorize('citizen', 'admin'), validateBody(updateRequestSchema), updateRequest);
router.post('/:requestId/cancel', authorize('citizen', 'admin'), cancelRequest);

// Atomic acceptance, escalation & verified completion
router.post(
  '/:requestId/accept',
  authorize('volunteer', 'police', 'ambulance', 'rescue', 'admin'),
  requireVerifiedResponder,
  acceptIncidentHandler
);
router.post(
  '/:requestId/escalate',
  authorize('volunteer', 'police', 'ambulance', 'rescue', 'admin'),
  escalateIncidentHandler
);
router.post(
  '/:requestId/confirm-resolved',
  authorize('citizen', 'volunteer', 'police', 'ambulance', 'rescue', 'admin'),
  confirmResolvedHandler
);

// Coordinator verification
router.patch('/:requestId/verify', authorize('admin'), validateBody(verifyRequestSchema), verifyRequest);

// S3 presigned upload/download (with authenticated local fallback)
router.post(
  '/:requestId/attachments/presign',
  validateBody(presignAttachmentSchema),
  getAttachmentPresign
);
router.post('/:requestId/attachments/local-upload', uploadLocalAttachment);
router.get('/:requestId/attachments/download', getAttachmentDownload);

export default router;
