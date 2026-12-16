import { z } from 'zod';

export const loginSchema = {
  body: z.object({
    email: z.string().trim().email().max(191),
    password: z.string().min(1).max(128),
  }),
};

export const createStaffSchema = {
  body: z
    .object({
      fullName: z.string().trim().min(2).max(120),
      email: z.string().trim().email().max(191),
      password: z.string().min(8).max(128),
      role: z.enum(['admin', 'receptionist', 'doctor']),
      departmentId: z.coerce.number().int().positive().nullable().optional(),
      specialization: z.string().trim().max(120).nullable().optional(),
      qualification: z.string().trim().max(120).nullable().optional(),
      roomNumber: z.string().trim().max(32).nullable().optional(),
    })
    .superRefine((data, ctx) => {
      if (data.role === 'doctor' && (data.departmentId === undefined || data.departmentId === null)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['departmentId'],
          message: 'Department is required when creating a doctor account',
        });
      }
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

export const changePasswordSchema = {
  body: z.object({
    currentPassword: z.string().min(1).max(128),
    newPassword: z.string().min(8).max(128),
  }),
};

export const resetStaffPasswordSchema = {
  params: z.object({
    id: z.coerce.number().int().positive(),
  }),
  body: z.object({
    newPassword: z.string().min(8).max(128),
  }),
};

export const revokeStaffTokensSchema = {
  params: z.object({
    id: z.coerce.number().int().positive(),
  }),
};
