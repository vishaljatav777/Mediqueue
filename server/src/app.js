import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { createHealthRouter } from './routes/health.routes.js';
import { createAuthRouter, createStaffRouter } from './routes/auth.routes.js';
import { createDepartmentRouter } from './routes/department.routes.js';
import { authService as defaultAuthService } from './services/auth.service.js';
import { departmentService as defaultDepartmentService } from './services/department.service.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';

export function createApp({
  clientOrigin = 'http://localhost:5173',
  checkDatabase,
  authService = defaultAuthService,
  departmentService = defaultDepartmentService,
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

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
