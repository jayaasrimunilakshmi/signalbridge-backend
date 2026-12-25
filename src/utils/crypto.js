import crypto from 'crypto';
import jwt from 'jsonwebtoken';

export function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 16) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('JWT_SECRET must be configured with at least 16 characters in production.');
    }
    throw new Error('JWT_SECRET environment variable is required.');
  }
  return secret;
}

export function generateOpaqueToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

export function signAuthJwt({ sub, role, jti }, expiresIn = process.env.JWT_EXPIRES_IN || '1d') {
  return jwt.sign({ sub, role, jti }, getJwtSecret(), {
    expiresIn,
    issuer: 'signalbridge-api',
    audience: 'signalbridge-web',
  });
}

export function verifyAuthJwt(token) {
  return jwt.verify(token, getJwtSecret(), {
    issuer: 'signalbridge-api',
    audience: 'signalbridge-web',
  });
}

export function parseDurationMs(durationStr = '1d') {
  const match = /^(\d+)([smhd])$/.exec(String(durationStr).trim());
  if (!match) return 24 * 60 * 60 * 1000;
  const value = Number(match[1]);
  const unit = match[2];
  const multipliers = {
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
  };
  return value * multipliers[unit];
}
