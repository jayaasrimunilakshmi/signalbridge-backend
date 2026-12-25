import { asyncHandler } from '../utils/AppError.js';
import { AUTH_COOKIE_NAME } from '../middleware/authenticate.js';
import {
  CSRF_COOKIE_NAME,
  getCookieSecurityOptions,
  issueCsrfCookie,
} from '../middleware/csrf.js';
import {
  loginUser,
  logoutSession,
  registerUser,
  requestPasswordReset,
  resendVerification,
  resetPassword,
  verifyEmailToken,
} from '../services/authService.js';

export const getCsrfToken = asyncHandler(async (req, res) => {
  const token = issueCsrfCookie(res, req);
  res.status(200).json({
    success: true,
    csrfToken: token,
  });
});

export const register = asyncHandler(async (req, res) => {
  const result = await registerUser(req.body, req.ip);
  const message = result.user.isEmailVerified
    ? 'Registration successful. Your account is verified and ready to sign in.'
    : result.emailDelivery?.delivered && !result.emailDelivery?.previewOnly
    ? 'Registration successful. Please check your email inbox for your verification link before signing in.'
    : result.emailDelivery?.previewOnly
    ? 'Registration created. Email verification is required before signing in (local fallback mode active).'
    : 'Account created, but the verification email could not be delivered right now. Please try Resend Verification once email delivery is configured.';

  res.status(201).json({
    success: true,
    message,
    data: result,
  });
});

export const verifyEmail = asyncHandler(async (req, res) => {
  const user = await verifyEmailToken(req.body.token, req.ip);
  res.status(200).json({
    success: true,
    message: 'Email verified successfully. You may now sign in.',
    data: { user },
  });
});

export const resendVerificationEmail = asyncHandler(async (req, res) => {
  const result = await resendVerification(req.body.email, req.ip);
  const delivered = result?.emailDelivery?.delivered !== false;
  res.status(200).json({
    success: true,
    message: delivered
      ? 'If the account exists and is unverified, a verification email has been dispatched.'
      : result?.emailDelivery?.error ||
        'Email verification service is not configured on the server yet.',
    data: {
      ...result,
      // Keep top-level devVerificationToken backward compatibility for existing UI callers
      ...(result?.emailDelivery?.devVerificationToken
        ? { devVerificationToken: result.emailDelivery.devVerificationToken }
        : {}),
    },
  });
});

export const login = asyncHandler(async (req, res) => {
  const { user, jwtToken, maxAgeMs } = await loginUser(req.body, {
    ipAddress: req.ip,
    userAgent: req.get('user-agent') || '',
  });

  const cookieSec = getCookieSecurityOptions(req);
  res.cookie(AUTH_COOKIE_NAME, jwtToken, {
    httpOnly: true,
    secure: cookieSec.secure,
    sameSite: cookieSec.sameSite,
    ...(cookieSec.domain ? { domain: cookieSec.domain } : {}),
    path: '/',
    maxAge: maxAgeMs,
  });

  const csrfToken = issueCsrfCookie(res, req);

  res.status(200).json({
    success: true,
    message: 'Signed in successfully.',
    data: { user, csrfToken },
  });
});

export const logout = asyncHandler(async (req, res) => {
  if (req.auth) {
    await logoutSession(req.auth, req.ip);
  }

  const cookieSec = getCookieSecurityOptions(req);
  res.clearCookie(AUTH_COOKIE_NAME, {
    httpOnly: true,
    secure: cookieSec.secure,
    sameSite: cookieSec.sameSite,
    ...(cookieSec.domain ? { domain: cookieSec.domain } : {}),
    path: '/',
  });
  res.clearCookie(CSRF_COOKIE_NAME, {
    httpOnly: false,
    secure: cookieSec.secure,
    sameSite: cookieSec.sameSite,
    ...(cookieSec.domain ? { domain: cookieSec.domain } : {}),
    path: '/',
  });

  res.status(200).json({
    success: true,
    message: 'Signed out successfully.',
  });
});

export const forgotPassword = asyncHandler(async (req, res) => {
  const result = await requestPasswordReset(req.body.email, req.ip);
  res.status(200).json({
    success: true,
    message: 'If an account matches that email, a password reset link has been sent.',
    data: result,
  });
});

export const resetPasswordHandler = asyncHandler(async (req, res) => {
  await resetPassword(req.body, req.ip);
  res.status(200).json({
    success: true,
    message: 'Password reset completed successfully. Please sign in with your new password.',
  });
});

export const me = asyncHandler(async (req, res) => {
  res.status(200).json({
    success: true,
    data: { user: req.user.toSafeJSON() },
  });
});

export const sessionStatus = asyncHandler(async (req, res) => {
  res.status(200).json({
    success: true,
    data: {
      authenticated: Boolean(req.user),
      user: req.user ? req.user.toSafeJSON() : null,
    },
  });
});
