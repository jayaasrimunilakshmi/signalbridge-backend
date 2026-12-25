import crypto from 'crypto';
import { AppError } from '../utils/AppError.js';
import { AUTH_COOKIE_NAME } from './authenticate.js';

export const CSRF_COOKIE_NAME = 'sb_csrf_token';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function getCookieSecurityOptions() {
  const isProd = process.env.NODE_ENV === 'production';
  const sameSite = process.env.COOKIE_SAMESITE || 'lax';
  const baseSecure = process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : isProd;
  const secure = sameSite === 'none' ? true : baseSecure;
  const domain = process.env.COOKIE_DOMAIN || undefined;

  return {
    secure,
    sameSite,
    ...(domain ? { domain } : {}),
  };
}

export function issueCsrfCookie(res) {
  const token = crypto.randomBytes(24).toString('hex');
  const sec = getCookieSecurityOptions();
  res.cookie(CSRF_COOKIE_NAME, token, {
    httpOnly: false, // Readable by frontend JS to send in X-CSRF-Token header
    secure: sec.secure,
    sameSite: sec.sameSite,
    ...(sec.domain ? { domain: sec.domain } : {}),
    path: '/',
    maxAge: 24 * 60 * 60 * 1000,
  });
  return token;
}

/**
 * Double-submit CSRF protection for cookie-authenticated state-changing requests.
 */
export function csrfProtection(req, res, next) {
  if (SAFE_METHODS.has(req.method)) {
    return next();
  }

  const hasAuthCookie = Boolean(req.cookies?.[AUTH_COOKIE_NAME]);
  if (!hasAuthCookie) {
    // Public unauthenticated endpoints (login, register, forgot-password, reset-password, verify-email)
    // do not carry an authenticated session cookie.
    return next();
  }

  const cookieToken = req.cookies?.[CSRF_COOKIE_NAME];
  const headerToken = req.get('X-CSRF-Token');

  if (!cookieToken || !headerToken) {
    return next(new AppError('CSRF token missing.', 403, 'CSRF_INVALID'));
  }

  const cookieBuf = Buffer.from(String(cookieToken));
  const headerBuf = Buffer.from(String(headerToken));

  if (cookieBuf.length !== headerBuf.length || !crypto.timingSafeEqual(cookieBuf, headerBuf)) {
    return next(new AppError('CSRF token mismatch.', 403, 'CSRF_INVALID'));
  }

  return next();
}
