import { z } from 'zod';
import { CATEGORY_ENUM, URGENCY_ENUM, coordinatesSchema } from './requestValidators.js';

export const RELAY_CHANNEL_ENUM = z.enum([
  'internet',
  'local_offline',
  'ble_gatt',
  'wifi_direct',
  'shelter_gateway',
  'broadcast',
]);

export const relayHopSchema = z.object({
  d: z.string().trim().min(2).max(60),
  t: z.string().datetime({ offset: true }),
  ch: RELAY_CHANNEL_ENUM.optional().default('local_offline'),
});

export const relayEnvelopeSchema = z.object({
  v: z.union([z.literal(1), z.literal(2)]).default(2),
  id: z.string().uuid('Relay envelope must include a valid UUID.'),
  cat: CATEGORY_ENUM,
  desc: z.string().trim().min(5).max(800),
  loc: z.string().trim().min(2).max(200),
  coords: coordinatesSchema,
  prio: URGENCY_ENUM.optional(),
  cit: z.string().trim().max(100).optional(),
  ts: z.string().datetime({ offset: true }),
  exp: z.string().datetime({ offset: true }).optional(),
  expiresAt: z.string().datetime({ offset: true }).optional(),
  channel: RELAY_CHANNEL_ENUM.optional().default('ble_gatt'),
  hops: z.array(relayHopSchema).max(12).optional().default([]),
  checksum: z.string().min(8).max(64).optional(),
});

export const syncBatchSchema = z.object({
  items: z
    .array(
      z.object({
        requestId: z.string().uuid(),
        citizenIdentifier: z.string().trim().max(100).optional(),
        category: CATEGORY_ENUM,
        description: z.string().trim().min(5).max(1200),
        approximateLocation: z.string().trim().min(2).max(200),
        coordinates: coordinatesSchema,
        priority: URGENCY_ENUM.optional(),
        offlineCreatedAt: z.string().datetime({ offset: true }),
        expiresAt: z.string().datetime({ offset: true }).optional(),
        payloadVersion: z.number().int().min(1).max(2).default(2),
        source: z.enum(['local_offline', 'device_relay', 'shelter_gateway']).default('local_offline'),
        channel: RELAY_CHANNEL_ENUM.optional().default('local_offline'),
        hops: z.array(relayHopSchema).max(12).optional().default([]),
        checksum: z.string().optional(),
      })
    )
    .min(1)
    .max(50),
});
