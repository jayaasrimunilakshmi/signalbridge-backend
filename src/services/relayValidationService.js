import crypto from 'crypto';
import { relayEnvelopeSchema } from '../validators/syncValidators.js';
import { AppError } from '../utils/AppError.js';

const FORBIDDEN_RELAY_KEYS = new Set([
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
 * Computes deterministic SHA-256 checksum for device-to-device relay envelopes
 * (Web Bluetooth GATT, Android BLE/Wi-Fi Direct mesh, Shelter Gateway, Broadcast).
 * Note: Integrity hashes detect corruption/tampering in transit but never bypass
 * coordinator verification when relayed by peer devices.
 */
export function computeRelayChecksum(payload) {
  const version = payload.v || 2;
  const id = payload.incidentId || payload.id;
  const cat = payload.category || payload.cat;
  const loc = payload.approximateLocation || payload.loc;
  const ts = payload.timestamp || payload.ts;
  const hops = payload.hops || [];
  const hopsDigest = hops.map((h) => `${h.d}@${h.t}`).join(',');
  return crypto
    .createHash('sha256')
    .update(`${version}|${id}|${cat}|${loc}|${ts}|${hopsDigest}`)
    .digest('hex')
    .slice(0, 16);
}

export function validateRelayEnvelope(rawPayload) {
  let obj = rawPayload;
  if (typeof rawPayload === 'string') {
    try {
      obj = JSON.parse(rawPayload);
    } catch {
      throw new AppError('Relay payload is not valid JSON.', 400, 'INVALID_RELAY_FORMAT');
    }
  }

  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new AppError('Relay payload must be a JSON object.', 400, 'INVALID_RELAY_FORMAT');
  }

  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_RELAY_KEYS.has(key)) {
      throw new AppError(
        `Relay payload contains forbidden sensitive field: ${key}`,
        400,
        'RELAY_PRIVACY_VIOLATION'
      );
    }
  }

  const parsed = relayEnvelopeSchema.safeParse(obj);
  if (!parsed.success) {
    throw new AppError(
      'Relay envelope validation failed.',
      400,
      'INVALID_RELAY_PAYLOAD',
      parsed.error.issues
    );
  }

  const data = parsed.data;
  if (data.expiresAt && new Date(data.expiresAt).getTime() < Date.now()) {
    throw new AppError('Relay message has exceeded its expiry policy window.', 410, 'RELAY_EXPIRED');
  }

  if (data.checksum) {
    const expected = computeRelayChecksum(data);
    if (data.checksum !== expected) {
      throw new AppError('Relay payload checksum verification failed.', 400, 'RELAY_CHECKSUM_MISMATCH');
    }
  }

  return {
    ...data,
    requiresCoordinatorVerification: true,
  };
}
