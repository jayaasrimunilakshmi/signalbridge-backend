import { Router } from 'express';
import { validateQrHandler } from '../controllers/syncController.js';
import { authenticate } from '../middleware/authenticate.js';

const router = Router();

router.use(authenticate);
router.post('/validate', validateQrHandler);

export default router;
