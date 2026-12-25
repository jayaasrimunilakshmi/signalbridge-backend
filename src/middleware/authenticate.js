import { Session } from '../models/Session.js';
import { User } from '../models/User.js';
import { AppError } from '../utils/AppError.js';
import { verifyAuthJwt } from '../utils/crypto.js';

export const AUTH_COOKIE_NAME = 'sb_access_token';

/**
 * Authenticates requests using HttpOnly JWT cookie, validates active server session,
 * and ensures user account is active.
 */
export async function authenticate(req, res, next) {
  try {
    const token = req.cookies?.[AUTH_COOKIE_NAME];
    if (!token) {
      return next(new AppError('Authentication required.', 401, 'AUTH_REQUIRED'));
    }

    let payload;
    try {
      payload = verifyAuthJwt(token);
    } catch (err) {
      const code = err.name === 'TokenExpiredError' ? 'SESSION_EXPIRED' : 'INVALID_TOKEN';
      return next(new AppError('Session is invalid or has expired.', 401, code));
    }

    if (!payload?.sub || !payload?.jti) {
      return next(new AppError('Malformed authentication token.', 401, 'INVALID_TOKEN'));
    }

    const session = await Session.findOne({
      jti: payload.jti,
      userId: payload.sub,
      revoked: false,
      expiresAt: { $gt: new Date() },
    }).lean();

    if (!session) {
      return next(new AppError('Session has been revoked or expired.', 401, 'SESSION_REVOKED'));
    }

    const user = await User.findById(payload.sub);
    if (!user) {
      return next(new AppError('User account no longer exists.', 401, 'USER_NOT_FOUND'));
    }

    if (user.accountStatus === 'suspended') {
      return next(new AppError('This account has been suspended.', 403, 'ACCOUNT_SUSPENDED'));
    }

    if (!user.isEmailVerified || user.accountStatus === 'pending_verification') {
      return next(new AppError('Email verification is required.', 403, 'EMAIL_NOT_VERIFIED'));
    }

    req.user = user;
    req.auth = {
      jti: payload.jti,
      role: user.role,
      userId: user._id.toString(),
    };

    return next();
  } catch (err) {
    return next(err);
  }
}

/**
 * Optional authentication: attaches req.user if valid session exists, otherwise continues as guest.
 */
export async function optionalAuthenticate(req, res, next) {
  const token = req.cookies?.[AUTH_COOKIE_NAME];
  if (!token) return next();

  try {
    const payload = verifyAuthJwt(token);
    const session = await Session.findOne({
      jti: payload.jti,
      userId: payload.sub,
      revoked: false,
      expiresAt: { $gt: new Date() },
    }).lean();
    if (!session) return next();

    const user = await User.findById(payload.sub);
    if (user && user.accountStatus === 'active' && user.isEmailVerified) {
      req.user = user;
      req.auth = { jti: payload.jti, role: user.role, userId: user._id.toString() };
    }
  } catch {
    // Ignore invalid optional tokens
  }
  return next();
}
