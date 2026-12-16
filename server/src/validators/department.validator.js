import { z } from 'zod';

export const DEPARTMENT_ASSIGNMENT_MODES = ['single_doctor', 'multi_doctor'];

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

export const departmentDoctorsParamsSchema = {
  params: z.object({
    id: z.coerce.number().int().positive(),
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
    assignmentMode: z.enum(DEPARTMENT_ASSIGNMENT_MODES).default('single_doctor'),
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
      assignmentMode: z.enum(DEPARTMENT_ASSIGNMENT_MODES).optional(),
    })
    .refine(
      (data) =>
        data.name !== undefined || data.isActive !== undefined || data.assignmentMode !== undefined,
      {
        message: 'At least one field (name, isActive, or assignmentMode) must be provided',
      }
    ),
};
