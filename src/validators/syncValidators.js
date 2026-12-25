import { z } from 'zod';
import { CATEGORY_ENUM, coordinatesSchema } from './requestValidators.js';

export const qrHopSchema = z.object({
  d: z.string().trim().min(2).max(40),
  t: z.string().datetime({ offset: true }),
});

export const qrPayloadSchema = z.object({
  v: z.union([z.literal(1), z.literal(2)]),
  id: z.string().uuid('QR payload must include a valid UUID.'),
  cat: CATEGORY_ENUM,
  desc: z.string().trim().min(5).max(800),
  loc: z.string().trim().min(2).max(200),
  coords: coordinatesSchema,
  ts: z.string().datetime({ offset: true }),
  origin: z.literal('offline_qr').default('offline_qr'),
  hops: z.array(qrHopSchema).max(12).optional().default([]),
  checksum: z.string().min(8).max(64).optional(),
});

export const syncBatchSchema = z.object({
  items: z
    .array(
      z.object({
        requestId: z.string().uuid(),
        category: CATEGORY_ENUM,
        description: z.string().trim().min(5).max(1200),
        approximateLocation: z.string().trim().min(2).max(200),
        coordinates: coordinatesSchema,
        offlineCreatedAt: z.string().datetime({ offset: true }),
        qrPayloadVersion: z.number().int().min(1).max(2).default(1),
        source: z.enum(['local_offline', 'qr_import']).default('local_offline'),
        hops: z.array(qrHopSchema).max(12).optional().default([]),
        checksum: z.string().optional(),
      })
    )
    .min(1)
    .max(50),
});
