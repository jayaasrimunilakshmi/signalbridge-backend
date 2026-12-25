import { Router } from 'express';
import { analyzeRequestHandler, getAiOverviewHandler } from '../controllers/aiController.js';
import { authenticate } from '../middleware/authenticate.js';
import { authorize } from '../middleware/authorize.js';
import { validateBody } from '../middleware/validate.js';
import { aiAnalyzeSchema } from '../validators/adminValidators.js';

const router = Router();

router.use(authenticate, authorize('admin'));
router.get('/overview', getAiOverviewHandler);
router.post('/analyze', validateBody(aiAnalyzeSchema), analyzeRequestHandler);

export default router;
