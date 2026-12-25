import { z } from 'zod';

export const createAssignmentSchema = z.object({
  requestId: z.string().uuid('Valid request UUID is required.'),
  volunteerId: z.string().trim().min(12, 'Valid volunteer ID is required.'),
  notes: z.string().trim().max(600).optional().default(''),
});

export const updateAssignmentStatusSchema = z.object({
  assignmentStatus: z.enum(['accepted', 'declined', 'in_progress', 'completed', 'cancelled']),
  notes: z.string().trim().max(600).optional(),
});
