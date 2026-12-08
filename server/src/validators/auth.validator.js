import { z } from 'zod';

export const loginSchema = {
  body: z.object({
    email: z.string().trim().email().max(191),
    password: z.string().min(1).max(128),
  }),
};

export const createStaffSchema = {
  body: z.object({
    fullName: z.string().trim().min(2).max(120),
    email: z.string().trim().email().max(191),
    password: z.string().min(8).max(128),
    role: z.enum(['admin', 'receptionist', 'doctor']),
    departmentId: z.coerce.number().int().positive().nullable().optional(),
  }),
};

export const updateStaffStatusSchema = {
  params: z.object({
    id: z.coerce.number().int().positive(),
  }),
  body: z.object({
    isActive: z.boolean(),
  }),
};
