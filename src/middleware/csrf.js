import crypto from 'crypto';
import { AppError } from '../utils/AppError.js';
import { AUTH_COOKIE_NAME } from './authenticate.js';

export const CSRF_COOKIE_NAME = 'sb_csrf_token';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function isCrossSiteHttpsRequest(req) {
  if (!req) return false;
  const proto = String(req.get?.('x-forwarded-proto') || req.protocol || '').toLowerCase();
  const isHttps = Boolean(req.secure || proto === 'https');
  if (!isHttps) return false;

  const origin = req.get?.('origin');
  const host = req.get?.('x-forwarded-host') || req.get?.('host');
  if (!origin || !host) return false;

  try {
    return new URL(origin).host !== host;
  } catch {
    return false;
  }
}

export function getCookieSecurityOptions(req = null) {
  const isProd = process.env.NODE_ENV === 'production';
  const explicitSameSite = (process.env.COOKIE_SAMESITE || '').trim().toLowerCase();
  const crossSiteHttps = isCrossSiteHttpsRequest(req);

  let sameSite = ['lax', 'strict', 'none'].includes(explicitSameSite)
    ? explicitSameSite
    : isProd
    ? 'none'
    : 'lax';

  // Cross-origin Vercel frontend -> Render backend over HTTPS requires SameSite=None; Secure
  if (crossSiteHttps && sameSite !== 'strict') {
    sameSite = 'none';
  }

  const baseSecure = process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : isProd;
  const secure = sameSite === 'none' || crossSiteHttps ? true : baseSecure;
  const domain = process.env.COOKIE_DOMAIN || undefined;

  return {
    secure,
    sameSite,
    ...(domain ? { domain } : {}),
  };
}

export function issueCsrfCookie(res, req = null) {
  const token = crypto.randomBytes(24).toString('hex');
  const sec = getCookieSecurityOptions(req);
  res.cookie(CSRF_COOKIE_NAME, token, {
    httpOnly: false, // Readable on same-origin JS; also returned in JSON body for cross-origin frontends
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
