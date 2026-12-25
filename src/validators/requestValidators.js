import { z } from 'zod';
import { INCIDENT_STATES } from '../utils/incidentStateMapper.js';

export const CATEGORY_ENUM = z.enum([
  'food',
  'water',
  'shelter',
  'medical',
  'rescue',
  'police',
  'other',
]);
export const URGENCY_ENUM = z.enum(['low', 'medium', 'high', 'critical']);
export const REQUEST_STATUS_ENUM = z.enum([
  'pending',
  'verified',
  'assigned',
  'in_progress',
  'completed',
  'cancelled',
  'rejected',
]);

export const coordinatesSchema = z
  .object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
  })
  .optional();

export const createRequestSchema = z.object({
  requestId: z.string().uuid().optional(),
  citizenIdentifier: z.string().trim().max(100).optional(),
  category: CATEGORY_ENUM,
  description: z.string().trim().min(5, 'Please provide more detail (min 5 characters).').max(1200),
  approximateLocation: z.string().trim().min(2, 'Approximate location is required.').max(200),
  coordinates: coordinatesSchema,
  priority: URGENCY_ENUM.optional(),
  offlineOrigin: z.boolean().optional().default(false),
  offlineCreatedAt: z.string().datetime({ offset: true }).optional(),
  expiresAt: z.string().datetime({ offset: true }).optional(),
});

export const updateRequestSchema = z.object({
  category: CATEGORY_ENUM.optional(),
  description: z.string().trim().min(5).max(1200).optional(),
  approximateLocation: z.string().trim().min(2).max(200).optional(),
  coordinates: coordinatesSchema,
});

export const verifyRequestSchema = z.object({
  status: z.enum(['verified', 'rejected', 'pending']),
  verifiedUrgency: URGENCY_ENUM.optional(),
  verificationNotes: z.string().trim().max(500).optional().default(''),
});

export const listRequestsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  category: CATEGORY_ENUM.optional(),
  status: REQUEST_STATUS_ENUM.optional(),
  incidentState: z.enum(INCIDENT_STATES).optional(),
  urgency: z.enum(['unreviewed', 'low', 'medium', 'high', 'critical']).optional(),
  location: z.string().trim().max(120).optional(),
  offlineOnly: z.enum(['true', 'false']).optional(),
  search: z.string().trim().max(100).optional(),
  sortBy: z.enum(['createdAt', 'updatedAt', 'verifiedUrgency', 'status', 'priority']).default('createdAt'),
  sortOrder: z.enum(['asc', 'desc']).default('desc'),
});

export const presignAttachmentSchema = z.object({
  fileName: z.string().trim().min(1).max(180),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']),
  size: z.number().int().min(1).max(5 * 1024 * 1024),
});
