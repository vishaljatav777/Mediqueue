import jwt from 'jsonwebtoken';
import { Server } from 'socket.io';
import { getJwtConfig } from '../config/env.js';
import { createDbAuthStateLookup } from '../middleware/auth.js';
import { logger } from '../utils/logger.js';
import { sanitizePublicQueuePayload } from './sanitizer.js';

let ioInstance = null;

function extractHandshakeToken(handshake = {}) {
  if (typeof handshake.auth?.token === 'string' && handshake.auth.token.trim()) {
    const raw = handshake.auth.token.trim();
    return raw.startsWith('Bearer ') ? raw.slice('Bearer '.length).trim() : raw;
  }

  const header = handshake.headers?.authorization;
  if (typeof header === 'string' && header.startsWith('Bearer ')) {
    const raw = header.slice('Bearer '.length).trim();
    return raw || null;
  }

  return null;
}

export function createSocketAuthMiddleware({
  findStaffAuthState = createDbAuthStateLookup(),
  jwtConfigProvider = getJwtConfig,
} = {}) {
  return async function authenticateSocket(socket, next) {
    const token = extractHandshakeToken(socket.handshake);
    if (!token) {
      return next(new Error('UNAUTHORIZED: Missing authorization token'));
    }

    let payload;
    try {
      const { secret } = jwtConfigProvider();
      payload = jwt.verify(token, secret);
    } catch {
      return next(new Error('UNAUTHORIZED: Invalid or expired token'));
    }

    const userId = Number(payload.sub);
    const tokenVersion = payload.tv;
    if (!Number.isInteger(userId) || userId <= 0 || !Number.isInteger(tokenVersion) || tokenVersion < 1) {
      return next(new Error('UNAUTHORIZED: Invalid or expired token'));
    }

    try {
      const staff = await findStaffAuthState(userId);
      if (!staff) {
        return next(new Error('UNAUTHORIZED: Invalid or expired token'));
      }
      if (!staff.isActive) {
        return next(new Error('FORBIDDEN: Staff account is deactivated'));
      }
      if (!staff.branchIsActive) {
        return next(new Error('FORBIDDEN: Hospital branch is inactive'));
      }
      if (Number(staff.tokenVersion) !== Number(tokenVersion)) {
        return next(new Error('UNAUTHORIZED: Session has been revoked'));
      }

      socket.data.user = {
        id: staff.id,
        branchId: staff.branchId,
        role: staff.role,
        departmentId: staff.departmentId,
        email: staff.email,
        fullName: staff.fullName,
        tokenVersion: staff.tokenVersion,
      };
      return next();
    } catch (error) {
      return next(error);
    }
  };
}

export function initSocket(
  httpServer,
  clientOrigin,
  {
    findStaffAuthState = createDbAuthStateLookup(),
    jwtConfigProvider = getJwtConfig,
  } = {}
) {
  ioInstance = new Server(httpServer, {
    cors: {
      origin: clientOrigin,
      methods: ['GET', 'POST'],
      credentials: true,
    },
  });

  // Public queue namespace (existing room architecture preserved)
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

  // Authenticated staff namespace (branch-scoped rooms, DB-backed JWT + token_version checks)
  const staffNamespace = ioInstance.of('/staff');
  staffNamespace.use(createSocketAuthMiddleware({ findStaffAuthState, jwtConfigProvider }));
  staffNamespace.on('connection', (socket) => {
    const branchId = socket.data.user?.branchId ?? 1;
    const staffRoom = `staff:branch:${branchId}`;
    socket.join(staffRoom);
    logger.info('Authenticated staff socket connected', {
      socketId: socket.id,
      staffUserId: socket.data.user?.id,
      branchId,
    });

    socket.on('disconnect', () => {
      logger.info('Authenticated staff socket disconnected', {
        socketId: socket.id,
        staffUserId: socket.data.user?.id,
      });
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

export function emitStaffBranchAlert(eventName, payload = {}) {
  if (!ioInstance || !payload.branchId) {
    return;
  }

  const staffRoom = `staff:branch:${payload.branchId}`;
  ioInstance.of('/staff').to(staffRoom).emit(eventName, {
    eventType: eventName,
    branchId: payload.branchId,
    departmentId: payload.departmentId ?? null,
    doctorProfileId: payload.doctorProfileId ?? null,
    flaggedTokensCount: Number(payload.flaggedTokensCount ?? 0),
    timestamp: payload.timestamp ?? new Date().toISOString(),
  });
}
