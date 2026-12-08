import { Server } from 'socket.io';
import { logger } from '../utils/logger.js';
import { sanitizePublicQueuePayload } from './sanitizer.js';

let ioInstance = null;

export function initSocket(httpServer, clientOrigin) {
  ioInstance = new Server(httpServer, {
    cors: {
      origin: clientOrigin,
      methods: ['GET', 'POST'],
      credentials: true,
    },
  });

  ioInstance.on('connection', (socket) => {
    logger.info('Socket client connected', { socketId: socket.id });
    socket.join('queue:all');

    socket.on('queue:subscribe', (departmentId) => {
      const parsedId = Number(departmentId);
      if (Number.isInteger(parsedId) && parsedId > 0) {
        socket.leave('queue:all');
        socket.join(`department:${parsedId}`);
      }
    });

    socket.on('queue:unsubscribe', (departmentId) => {
      const parsedId = Number(departmentId);
      if (Number.isInteger(parsedId) && parsedId > 0) {
        socket.leave(`department:${parsedId}`);
      }
    });

    socket.on('disconnect', () => {
      logger.info('Socket client disconnected', { socketId: socket.id });
    });
  });

  return ioInstance;
}

export function getSocketServer() {
  return ioInstance;
}

export function emitPublicQueueUpdate(eventName, payload) {
  if (!ioInstance) {
    return;
  }

  const safePayload = sanitizePublicQueuePayload({ ...payload, eventType: eventName });
  const targets = safePayload.departmentId
    ? [`department:${safePayload.departmentId}`, 'queue:all']
    : ['queue:all'];

  ioInstance.to(targets).emit(eventName, safePayload);
}
