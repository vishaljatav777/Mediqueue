import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { createHealthRouter } from './routes/health.routes.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';

export function createApp({ clientOrigin = 'http://localhost:5173', checkDatabase } = {}) {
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

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
