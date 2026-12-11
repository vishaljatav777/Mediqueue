import { z } from 'zod';

export const listPublicDepartmentsSchema = {
  query: z.object({
    branchId: z.coerce.number().int().positive().optional(),
    branchCode: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9]{2,16}$/)
      .optional(),
  }),
};

export const createDepartmentSchema = {
  body: z.object({
    branchId: z.coerce.number().int().positive().optional(),
    code: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9]{2,16}$/, 'Department code must be 2-16 alphanumeric characters'),
    name: z.string().trim().min(2).max(120),
  }),
};

export const updateDepartmentSchema = {
  params: z.object({
    id: z.coerce.number().int().positive(),
  }),
  body: z
    .object({
      name: z.string().trim().min(2).max(120).optional(),
      isActive: z.boolean().optional(),
    })
    .refine((data) => data.name !== undefined || data.isActive !== undefined, {
      message: 'At least one field (name or isActive) must be provided',
    }),
};
