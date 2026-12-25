import { Router } from 'express';
import {
  changePassword,
  getProfile,
  listMySessions,
  revokeOtherSessions,
  updateProfile,
} from '../controllers/userController.js';
import { authenticate } from '../middleware/authenticate.js';
import { validateBody } from '../middleware/validate.js';
import { changePasswordSchema, updateProfileSchema } from '../validators/authValidators.js';
import { AppError } from '../utils/AppError.js';
import { recordActivity } from '../utils/auditLogger.js';

const FORBIDDEN_PROFILE_FIELDS = ['role', 'accountStatus', 'volunteerStatus', 'isEmailVerified', 'passwordHash'];

async function rejectForbiddenRoleFields(req, res, next) {
  const attempted = FORBIDDEN_PROFILE_FIELDS.filter(
    (field) => Object.prototype.hasOwnProperty.call(req.body || {}, field)
  );
  if (attempted.length > 0) {
    await recordActivity({
      actorId: req.user?._id,
      actorRole: req.user?.role || 'unknown',
      action: 'UNAUTHORIZED_ROLE_CHANGE_ATTEMPT',
      entityType: 'User',
      entityId: req.user?._id?.toString() || '',
      metadata: { attemptedFields: attempted },
      ipAddress: req.ip,
    });
    return next(
      new AppError(
        'Modifying role, verification status, or account privileges is not permitted.',
        403,
        'ROLE_MODIFICATION_FORBIDDEN'
      )
    );
  }
  return next();
}

const router = Router();

router.use(authenticate);
router.get('/profile', getProfile);
router.patch('/profile', rejectForbiddenRoleFields, validateBody(updateProfileSchema), updateProfile);
router.post('/change-password', validateBody(changePasswordSchema), changePassword);
router.get('/sessions', listMySessions);
router.post('/sessions/revoke-others', revokeOtherSessions);

export default router;
