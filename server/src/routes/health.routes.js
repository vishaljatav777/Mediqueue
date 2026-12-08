import { Router } from 'express';

export function createHealthRouter({ checkDatabase } = {}) {
  const router = Router();

  router.get('/health', async (_req, res, next) => {
    try {
      let database = 'not_configured';
      if (typeof checkDatabase === 'function') {
        await checkDatabase();
        database = 'connected';
      }

      res.json({
        status: 'ok',
        service: 'mediqueue-server',
        database,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
