import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { createHealthRouter } from './routes/health.routes.js';
import { createAuthRouter, createStaffRouter } from './routes/auth.routes.js';
import { createDepartmentRouter } from './routes/department.routes.js';
import { createQueuePublicRouter, createTokenRouter } from './routes/token.routes.js';
import { createAuditRouter } from './routes/audit.routes.js';
import { authService as defaultAuthService } from './services/auth.service.js';
import { departmentService as defaultDepartmentService } from './services/department.service.js';
import { tokenService as defaultTokenService } from './services/token.service.js';
import { auditService as defaultAuditService } from './services/audit.service.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';

export function createApp({
  clientOrigin = 'http://localhost:5173',
  checkDatabase,
  authService = defaultAuthService,
  departmentService = defaultDepartmentService,
  tokenService = defaultTokenService,
  auditService = defaultAuditService,
} = {}) {
  const app = express();

  app.use(helmet());
  app.use(
    cors({
      origin: clientOrigin,
      credentials: true,
    })
  );
  app.use(express.json({ limit: '1mb' }));

  app.use('/api', createHealthRouter({ checkDatabase }));
  app.use('/api/auth', createAuthRouter({ authService }));
  app.use('/api/staff', createStaffRouter({ authService }));
  app.use('/api/departments', createDepartmentRouter({ departmentService }));
  app.use('/api/queues', createQueuePublicRouter({ tokenService }));
  app.use('/api/tokens', createTokenRouter({ tokenService }));
  app.use('/api/audit-logs', createAuditRouter({ auditService }));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
