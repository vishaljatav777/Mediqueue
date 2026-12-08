import http from 'node:http';
import { loadEnv } from './config/env.js';
import { closePool, createPool, query } from './config/db.js';
import { createApp } from './app.js';
import { initSocket } from './socket/index.js';
import { logger } from './utils/logger.js';

const env = loadEnv();
createPool(env);

const app = createApp({
  clientOrigin: env.CLIENT_ORIGIN,
  checkDatabase: () => query('SELECT 1 AS ok'),
});

const httpServer = http.createServer(app);
initSocket(httpServer, env.CLIENT_ORIGIN);

httpServer.listen(env.PORT, () => {
  logger.info('MediQueue server listening', {
    port: env.PORT,
    nodeEnv: env.NODE_ENV,
  });
});

async function shutdown(signal) {
  logger.info('Shutting down MediQueue server', { signal });
  httpServer.close(async () => {
    await closePool();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
