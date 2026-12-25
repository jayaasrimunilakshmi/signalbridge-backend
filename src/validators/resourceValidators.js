import { z } from 'zod';
import { CATEGORY_ENUM, coordinatesSchema } from './requestValidators.js';

export const createResourceSchema = z.object({
  category: CATEGORY_ENUM,
  title: z.string().trim().min(2).max(120),
  quantity: z.coerce.number().min(0).max(1000000),
  unit: z.string().trim().min(1).max(40).default('units'),
  description: z.string().trim().max(600).optional().default(''),
  approximateLocation: z.string().trim().min(2).max(200),
  coordinates: coordinatesSchema,
  availabilityStatus: z.enum(['available', 'limited', 'depleted']).default('available'),
});

export const updateResourceSchema = createResourceSchema.partial();

export const verifyResourceSchema = z.object({
  verificationStatus: z.enum(['approved', 'rejected', 'pending']),
});

export const listResourcesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  category: CATEGORY_ENUM.optional(),
  availabilityStatus: z.enum(['available', 'limited', 'depleted']).optional(),
  verificationStatus: z.enum(['pending', 'approved', 'rejected']).optional(),
  search: z.string().trim().max(100).optional(),
});
