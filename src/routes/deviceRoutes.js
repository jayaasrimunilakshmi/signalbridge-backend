import { Router } from 'express';
import {
  listShelterGatewaysHandler,
  registerDeviceHandler,
  responderHeartbeatHandler,
} from '../controllers/deviceController.js';
import { authenticate } from '../middleware/authenticate.js';

const router = Router();

router.get('/gateways', listShelterGatewaysHandler);

router.use(authenticate);
router.post('/register', registerDeviceHandler);
router.post('/heartbeat', responderHeartbeatHandler);

export default router;
