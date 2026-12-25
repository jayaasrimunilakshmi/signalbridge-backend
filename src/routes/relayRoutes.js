import { Router } from 'express';
import {
  ingestGatewayRelayHandler,
  validateRelayHandler,
} from '../controllers/syncController.js';
import { authenticate } from '../middleware/authenticate.js';
import { authorize } from '../middleware/authorize.js';

const router = Router();

router.use(authenticate);
router.post('/validate', validateRelayHandler);
router.post(
  '/gateway',
  authorize('citizen', 'volunteer', 'police', 'ambulance', 'rescue', 'admin'),
  ingestGatewayRelayHandler
);

export default router;
