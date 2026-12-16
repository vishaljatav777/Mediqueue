import { z } from 'zod';

export const DOCTOR_AVAILABILITY_STATUSES = [
  'available',
  'busy',
  'on_break',
  'off_duty',
  'unavailable',
];

export const listDoctorsQuerySchema = {
  query: z.object({
    branchId: z.coerce.number().int().positive().optional(),
    departmentId: z.coerce.number().int().positive().optional(),
    availabilityStatus: z.enum(DOCTOR_AVAILABILITY_STATUSES).optional(),
    includeInactive: z
      .enum(['true', 'false'])
      .optional()
      .transform((val) => val === 'true'),
  }),
};

export const doctorIdParamSchema = {
  params: z.object({
    id: z.coerce.number().int().positive(),
  }),
};

export const updateDoctorProfileSchema = {
  params: z.object({
    id: z.coerce.number().int().positive(),
  }),
  body: z
    .object({
      departmentId: z.coerce.number().int().positive().optional(),
      specialization: z.string().trim().max(120).nullable().optional(),
      qualification: z.string().trim().max(120).nullable().optional(),
      roomNumber: z.string().trim().max(32).nullable().optional(),
      isAcceptingWalkIns: z.boolean().optional(),
      isActive: z.boolean().optional(),
    })
    .refine(
      (data) =>
        data.departmentId !== undefined ||
        data.specialization !== undefined ||
        data.qualification !== undefined ||
        data.roomNumber !== undefined ||
        data.isAcceptingWalkIns !== undefined ||
        data.isActive !== undefined,
      {
        message: 'At least one doctor profile field must be provided',
      }
    ),
};

export const updateDoctorAvailabilitySchema = {
  params: z.object({
    id: z.coerce.number().int().positive(),
  }),
  body: z.object({
    availabilityStatus: z.enum(DOCTOR_AVAILABILITY_STATUSES),
    reason: z.string().trim().max(255).nullable().optional(),
    isAcceptingWalkIns: z.boolean().optional(),
  }),
};

export const updateOwnAvailabilitySchema = {
  body: z.object({
    availabilityStatus: z.enum(DOCTOR_AVAILABILITY_STATUSES),
    reason: z.string().trim().max(255).nullable().optional(),
    isAcceptingWalkIns: z.boolean().optional(),
  }),
};
