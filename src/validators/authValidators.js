import { z } from 'zod';
import { coordinatesSchema } from './requestValidators.js';

const strongPassword = z
  .string()
  .min(8, 'Password must be at least 8 characters long.')
  .max(128, 'Password must not exceed 128 characters.')
  .regex(/[A-Z]/, 'Password must contain at least one uppercase letter.')
  .regex(/[a-z]/, 'Password must contain at least one lowercase letter.')
  .regex(/[0-9]/, 'Password must contain at least one number.');

const phoneSchema = z
  .string()
  .trim()
  .max(25, 'Phone number must not exceed 25 characters.')
  .refine(
    (val) => {
      if (!val) return true;
      const digits = val.replace(/\D/g, '');
      return /^\+?[0-9\s().-]+$/.test(val) && digits.length >= 7 && digits.length <= 15;
    },
    { message: 'Please enter a valid phone number (7 to 15 digits).' }
  );

export const registerSchema = z
  .object({
    name: z.string().trim().min(2, 'Full name must be at least 2 characters.').max(100),
    email: z.string().trim().email('Please provide a valid email address.').toLowerCase(),
    phone: phoneSchema.optional().default(''),
    password: strongPassword,
    confirmPassword: z.string(),
    preferredLanguage: z.enum(['en', 'ta']).default('en'),
    role: z.enum(['citizen', 'volunteer', 'police', 'ambulance', 'rescue'], {
      errorMap: () => ({
        message: 'Role must be citizen, volunteer, police, ambulance, or rescue.',
      }),
    }),
    acceptedTerms: z.literal(true, {
      errorMap: () => ({ message: 'You must accept the terms and privacy notice.' }),
    }),
    serviceArea: z.string().trim().max(120).optional().default(''),
    department: z.string().trim().max(120).optional().default(''),
    badgeReference: z.string().trim().max(80).optional().default(''),
    volunteerSkills: z.array(z.string().trim().max(60)).max(15).optional().default([]),
    trainingCertifications: z.array(z.string().trim().max(60)).max(15).optional().default([]),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: 'Passwords do not match.',
    path: ['confirmPassword'],
  });

export const loginSchema = z.object({
  email: z.string().trim().email('Please provide a valid email address.').toLowerCase(),
  password: z.string().min(1, 'Password is required.'),
});

export const verifyEmailSchema = z.object({
  token: z.string().trim().min(10, 'Verification token is invalid.'),
});

export const resendVerificationSchema = z.object({
  email: z.string().trim().email('Please provide a valid email address.').toLowerCase(),
});

export const forgotPasswordSchema = z.object({
  email: z.string().trim().email('Please provide a valid email address.').toLowerCase(),
});

export const resetPasswordSchema = z
  .object({
    token: z.string().trim().min(10, 'Reset token is invalid.'),
    password: strongPassword,
    confirmPassword: z.string(),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: 'Passwords do not match.',
    path: ['confirmPassword'],
  });

export const updateProfileSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  phone: phoneSchema.optional(),
  preferredLanguage: z.enum(['en', 'ta']).optional(),
  volunteerAvailability: z.enum(['available', 'busy', 'offline']).optional(),
  volunteerSkills: z.array(z.string().trim().max(60)).max(15).optional(),
  trainingCertifications: z.array(z.string().trim().max(60)).max(15).optional(),
  serviceArea: z.string().trim().max(120).optional(),
  department: z.string().trim().max(120).optional(),
  lastKnownCoordinates: coordinatesSchema,
});

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Current password is required.'),
    newPassword: strongPassword,
    confirmPassword: z.string(),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    message: 'New passwords do not match.',
    path: ['confirmPassword'],
  })
  .refine((data) => data.currentPassword !== data.newPassword, {
    message: 'New password must be different from your current password.',
    path: ['newPassword'],
  });
