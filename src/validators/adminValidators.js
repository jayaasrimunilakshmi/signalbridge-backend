import { z } from 'zod';
import { CATEGORY_ENUM } from './requestValidators.js';

export const updateVolunteerVerificationSchema = z.object({
  volunteerStatus: z.enum(['verified', 'rejected', 'pending']),
});

export const updateUserStatusSchema = z.object({
  accountStatus: z.enum(['active', 'suspended']),
});

export const aiAnalyzeSchema = z.object({
  requestId: z.string().uuid().optional(),
  category: CATEGORY_ENUM.optional(),
  description: z.string().trim().min(5).max(1200),
  approximateLocation: z.union([z.string().trim().min(2).max(200), z.literal('')]).optional().default(''),
});
