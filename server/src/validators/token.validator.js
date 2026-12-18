import { z } from 'zod';

const TOKEN_PRIORITIES = ['normal', 'priority', 'emergency'];
const TOKEN_STATUSES = [
  'waiting',
  'called',
  'in_consultation',
  'completed',
  'skipped',
  'cancelled',
];

export const issueTokenSchema = {
  body: z.object({
    branchId: z.coerce.number().int().positive().optional(),
    departmentId: z.coerce.number().int().positive(),
    patientName: z.string().trim().min(2).max(120),
    patientPhone: z
      .string()
      .trim()
      .regex(/^[0-9+\-\s()]{7,20}$/, 'Invalid phone number format'),
    priority: z.enum(TOKEN_PRIORITIES).default('normal'),
    preferredDoctorId: z.coerce.number().int().positive().nullable().optional(),
    assignedDoctorId: z.coerce.number().int().positive().nullable().optional(),
    notes: z.string().trim().max(500).optional(),
  }),
};

export const listStaffTokensSchema = {
  query: z.object({
    branchId: z.coerce.number().int().positive().optional(),
    departmentId: z.coerce.number().int().positive().optional(),
    assignedDoctorId: z.coerce.number().int().positive().optional(),
    reassignmentRequired: z
      .enum(['true', 'false'])
      .optional()
      .transform((val) => (val === undefined ? undefined : val === 'true')),
    status: z.enum(TOKEN_STATUSES).optional(),
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD')
      .optional(),
  }),
};

export const publicQueuesQuerySchema = {
  query: z.object({
    branchId: z.coerce.number().int().positive().optional(),
    branchCode: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9]{2,16}$/)
      .optional(),
    departmentId: z.coerce.number().int().positive().optional(),
  }),
};

export const trackTokenQuerySchema = {
  query: z.object({
    branchId: z.coerce.number().int().positive().optional(),
    branchCode: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9]{2,16}$/)
      .optional(),
    tokenNumber: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9]{2,16}-\d{1,6}$/, 'Invalid token number format'),
  }),
};

export const callNextTokenSchema = {
  body: z.object({
    branchId: z.coerce.number().int().positive().optional(),
    departmentId: z.coerce.number().int().positive(),
    doctorId: z.coerce.number().int().positive().optional(),
  }),
};

export const updateTokenStatusSchema = {
  params: z.object({
    id: z.coerce.number().int().positive(),
  }),
  body: z
    .object({
      status: z.enum(TOKEN_STATUSES),
      notes: z.string().trim().max(500).optional(),
      assignedDoctorId: z.any().optional(),
    })
    .superRefine((data, ctx) => {
      if (data.assignedDoctorId !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['assignedDoctorId'],
          message: 'Use PATCH /api/tokens/:id/reassign with a reason to change doctor assignment',
        });
      }
    }),
};

export const reassignTokenSchema = {
  params: z.object({
    id: z.coerce.number().int().positive(),
  }),
  body: z.object({
    toDoctorId: z.coerce.number().int().positive(),
    reason: z.string().trim().min(3).max(255),
  }),
};

export const tokenIdParamSchema = {
  params: z.object({
    id: z.coerce.number().int().positive(),
  }),
};
