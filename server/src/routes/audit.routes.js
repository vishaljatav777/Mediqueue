import { Router } from 'express';
import { authenticate, authorize } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { listAuditLogsSchema } from '../validators/audit.validator.js';
import { createAuditController } from '../controllers/audit.controller.js';

export function createAuditRouter({ auditService }) {
  const router = Router();
  const controller = createAuditController(auditService);

  router.get('/', authenticate, authorize('admin'), validate(listAuditLogsSchema), controller.listLogs);

  return router;
}
