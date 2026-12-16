import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { createHealthRouter } from './routes/health.routes.js';
import { createAuthRouter, createStaffRouter } from './routes/auth.routes.js';
import { createDepartmentRouter } from './routes/department.routes.js';
import { createDoctorRouter } from './routes/doctor.routes.js';
import { createQueuePublicRouter, createTokenRouter } from './routes/token.routes.js';
import { createAuditRouter } from './routes/audit.routes.js';
import { authenticate as defaultAuthenticate, createAuthenticate } from './middleware/auth.js';
import { authService as defaultAuthService } from './services/auth.service.js';
import { departmentService as defaultDepartmentService } from './services/department.service.js';
import { doctorService as defaultDoctorService } from './services/doctor.service.js';
import { tokenService as defaultTokenService } from './services/token.service.js';
import { auditService as defaultAuditService } from './services/audit.service.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';

export function createApp({
  clientOrigin = 'http://localhost:5173',
  checkDatabase,
  authService = defaultAuthService,
  departmentService = defaultDepartmentService,
  doctorService = defaultDoctorService,
  tokenService = defaultTokenService,
  auditService = defaultAuditService,
  findStaffAuthState,
  authenticateMiddleware,
} = {}) {
  const app = express();
  const resolvedAuthenticate =
    authenticateMiddleware ||
    (findStaffAuthState ? createAuthenticate({ findStaffAuthState }) : defaultAuthenticate);

  app.use(helmet());
  app.use(
    cors({
      origin: clientOrigin,
      credentials: true,
    })
  );
  app.use(express.json({ limit: '1mb' }));

  app.use('/api', createHealthRouter({ checkDatabase }));
  app.use('/api/auth', createAuthRouter({ authService, authenticateMiddleware: resolvedAuthenticate }));
  app.use('/api/staff', createStaffRouter({ authService, authenticateMiddleware: resolvedAuthenticate }));
  app.use(
    '/api/departments',
    createDepartmentRouter({
      departmentService,
      doctorService,
      authenticateMiddleware: resolvedAuthenticate,
    })
  );
  app.use('/api/doctors', createDoctorRouter({ doctorService, authenticateMiddleware: resolvedAuthenticate }));
  app.use('/api/queues', createQueuePublicRouter({ tokenService }));
  app.use('/api/tokens', createTokenRouter({ tokenService, authenticateMiddleware: resolvedAuthenticate }));
  app.use('/api/audit-logs', createAuditRouter({ auditService, authenticateMiddleware: resolvedAuthenticate }));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
