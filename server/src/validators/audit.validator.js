import { z } from 'zod';

export const listAuditLogsSchema = {
  query: z.object({
    action: z.string().trim().min(1).max(80).optional(),
    entityType: z.string().trim().min(1).max(64).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).max(100000).default(0),
  }),
};
