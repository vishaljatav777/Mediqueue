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
    notes: z.string().trim().max(500).optional(),
  }),
};

export const listStaffTokensSchema = {
  query: z.object({
    branchId: z.coerce.number().int().positive().optional(),
    departmentId: z.coerce.number().int().positive().optional(),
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
  }),
};

export const updateTokenStatusSchema = {
  params: z.object({
    id: z.coerce.number().int().positive(),
  }),
  body: z.object({
    status: z.enum(TOKEN_STATUSES),
    assignedDoctorId: z.coerce.number().int().positive().nullable().optional(),
    notes: z.string().trim().max(500).optional(),
  }),
};
