import crypto from 'crypto';
import { qrPayloadSchema } from '../validators/syncValidators.js';
import { AppError } from '../utils/AppError.js';

const FORBIDDEN_QR_KEYS = new Set([
  'password',
  'passwordHash',
  'token',
  'jwt',
  'secret',
  'email',
  'phone',
  'ssn',
]);

/**
 * Deterministic SHA-256 integrity checksum for v1 and multi-hop v2 QR payloads.
 * Note: Integrity checksums detect corruption/tampering but do not authenticate origin;
 * imported QR requests always require coordinator verification.
 */
export function computeQrChecksum(payload) {
  const version = payload.v || 1;
  const base = `${version}|${payload.id}|${payload.cat}|${payload.loc}|${payload.ts}`;
  if (version >= 2) {
    const hopsDigest = (payload.hops || []).map((h) => `${h.d}@${h.t}`).join(',');
    return crypto
      .createHash('sha256')
      .update(`${base}|${hopsDigest}`)
      .digest('hex')
      .slice(0, 16);
  }
  return crypto.createHash('sha256').update(base).digest('hex').slice(0, 16);
}

export function validateQrPayload(rawPayload) {
  let obj = rawPayload;
  if (typeof rawPayload === 'string') {
    try {
      obj = JSON.parse(rawPayload);
    } catch {
      throw new AppError('QR payload is not valid JSON.', 400, 'INVALID_QR_FORMAT');
    }
  }

  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new AppError('QR payload must be a JSON object.', 400, 'INVALID_QR_FORMAT');
  }

  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_QR_KEYS.has(key)) {
      throw new AppError(
        `QR payload contains forbidden sensitive field: ${key}`,
        400,
        'QR_PRIVACY_VIOLATION'
      );
    }
  }

  const parsed = qrPayloadSchema.safeParse(obj);
  if (!parsed.success) {
    throw new AppError(
      'QR payload validation failed.',
      400,
      'INVALID_QR_PAYLOAD',
      parsed.error.issues
    );
  }

  const data = parsed.data;
  if (data.checksum) {
    const expected = computeQrChecksum(data);
    if (data.checksum !== expected) {
      throw new AppError('QR payload checksum verification failed.', 400, 'QR_CHECKSUM_MISMATCH');
    }
  }

  return {
    ...data,
    requiresCoordinatorVerification: true,
  };
}
