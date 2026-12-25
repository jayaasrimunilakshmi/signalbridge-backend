import { Router } from 'express';
import {
  forgotPassword,
  getCsrfToken,
  login,
  logout,
  me,
  register,
  resendVerificationEmail,
  resetPasswordHandler,
  sessionStatus,
  verifyEmail,
} from '../controllers/authController.js';
import { authenticate, optionalAuthenticate } from '../middleware/authenticate.js';
import { authRateLimiter } from '../middleware/rateLimiter.js';
import { validateBody } from '../middleware/validate.js';
import {
  forgotPasswordSchema,
  loginSchema,
  registerSchema,
  resendVerificationSchema,
  resetPasswordSchema,
  verifyEmailSchema,
} from '../validators/authValidators.js';

const router = Router();

router.get('/csrf-token', getCsrfToken);
router.post('/register', authRateLimiter, validateBody(registerSchema), register);
router.post('/verify-email', authRateLimiter, validateBody(verifyEmailSchema), verifyEmail);
router.post(
  '/resend-verification',
  authRateLimiter,
  validateBody(resendVerificationSchema),
  resendVerificationEmail
);
router.post('/login', authRateLimiter, validateBody(loginSchema), login);
router.post('/logout', optionalAuthenticate, logout);
router.post('/forgot-password', authRateLimiter, validateBody(forgotPasswordSchema), forgotPassword);
router.post('/reset-password', authRateLimiter, validateBody(resetPasswordSchema), resetPasswordHandler);
router.get('/session', optionalAuthenticate, sessionStatus);
router.get('/me', authenticate, me);

export default router;
