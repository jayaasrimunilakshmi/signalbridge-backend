import { z } from 'zod';

export const createAssignmentSchema = z.object({
  requestId: z.string().uuid('Valid request UUID is required.'),
  volunteerId: z.string().trim().min(12, 'Valid responder ID is required.'),
  assignmentType: z.enum(['primary', 'backup']).optional().default('primary'),
  notes: z.string().trim().max(600).optional().default(''),
});

export const updateAssignmentStatusSchema = z.object({
  assignmentStatus: z.enum([
    'acknowledged',
    'accepted',
    'declined',
    'in_progress',
    'unable_to_continue',
    'unconfirmed',
    'completed',
    'cancelled',
  ]),
  notes: z.string().trim().max(600).optional(),
  unableReason: z.string().trim().max(400).optional(),
});
