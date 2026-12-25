import { Router } from 'express';
import {
  cancelRequest,
  createRequest,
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
import { authorize } from '../middleware/authorize.js';
import { validateBody, validateQuery } from '../middleware/validate.js';
import {
  createRequestSchema,
  listRequestsQuerySchema,
  presignAttachmentSchema,
  updateRequestSchema,
  verifyRequestSchema,
} from '../validators/requestValidators.js';

const router = Router();

router.use(authenticate);

// Local attachment fallback download route (authenticated & ownership-checked)
router.get('/attachments/local-file', serveLocalAttachment);
router.get('/citizen-summary', authorize('citizen'), getCitizenSummary);

router.post('/', authorize('citizen', 'volunteer', 'admin'), validateBody(createRequestSchema), createRequest);
router.get('/', validateQuery(listRequestsQuerySchema), listRequests);
router.get('/:requestId', getRequest);
router.patch('/:requestId', authorize('citizen', 'admin'), validateBody(updateRequestSchema), updateRequest);
router.post('/:requestId/cancel', authorize('citizen', 'admin'), cancelRequest);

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
