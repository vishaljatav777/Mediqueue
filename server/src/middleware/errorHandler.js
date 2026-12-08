import { AppError, NotFoundError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

export function notFoundHandler(req, _res, next) {
  next(new NotFoundError(`Route not found: ${req.method} ${req.originalUrl}`));
}

export function errorHandler(err, req, res, _next) {
  const statusCode = err instanceof AppError ? err.statusCode : 500;
  const code = err instanceof AppError ? err.code : 'INTERNAL_ERROR';

  if (statusCode >= 500) {
    logger.error('Unhandled server error', {
      method: req.method,
      path: req.originalUrl,
      code,
      errorMessage: err.message,
    });
  }

  const payload = {
    error: {
      code,
      message: statusCode >= 500 ? 'Internal server error' : err.message,
    },
  };

  if (err instanceof AppError && err.details) {
    payload.error.details = err.details;
  }

  res.status(statusCode).json(payload);
}
