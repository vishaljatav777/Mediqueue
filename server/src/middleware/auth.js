import jwt from 'jsonwebtoken';
import { getJwtConfig } from '../config/env.js';
import { ForbiddenError, UnauthorizedError } from '../utils/errors.js';

export function authenticate(req, _res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return next(new UnauthorizedError('Missing or invalid authorization header'));
  }

  const token = header.slice('Bearer '.length).trim();
  if (!token) {
    return next(new UnauthorizedError('Missing bearer token'));
  }

  try {
    const { secret } = getJwtConfig();
    const payload = jwt.verify(token, secret);
    req.user = {
      id: payload.sub,
      role: payload.role,
      departmentId: payload.departmentId ?? null,
      email: payload.email,
      fullName: payload.fullName,
    };
    return next();
  } catch {
    return next(new UnauthorizedError('Invalid or expired token'));
  }
}

export function authorize(...allowedRoles) {
  return (req, _res, next) => {
    if (!req.user) {
      return next(new UnauthorizedError('Authentication required'));
    }
    if (!allowedRoles.includes(req.user.role)) {
      return next(new ForbiddenError('You do not have permission to perform this action'));
    }
    return next();
  };
}
