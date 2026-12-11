import jwt from 'jsonwebtoken';
import { query as defaultQuery } from '../config/db.js';
import { getJwtConfig } from '../config/env.js';
import { ForbiddenError, UnauthorizedError } from '../utils/errors.js';

export function createDbAuthStateLookup(query = defaultQuery) {
  return async function findStaffAuthState(staffUserId) {
    const rows = await query(
      `SELECT u.id, u.branch_id, u.role, u.department_id, u.email, u.full_name,
              u.is_active, u.token_version,
              b.is_active AS branch_is_active
         FROM staff_users u
         INNER JOIN branches b ON b.id = u.branch_id
        WHERE u.id = ?
        LIMIT 1`,
      [staffUserId]
    );

    const row = rows[0];
    if (!row) {
      return null;
    }

    return {
      id: row.id,
      branchId: row.branch_id,
      role: row.role,
      departmentId: row.department_id ?? null,
      email: row.email,
      fullName: row.full_name,
      isActive: Boolean(row.is_active),
      tokenVersion: Number(row.token_version),
      branchIsActive: Boolean(row.branch_is_active),
    };
  };
}

export function createAuthenticate({
  findStaffAuthState = createDbAuthStateLookup(),
  jwtConfigProvider = getJwtConfig,
} = {}) {
  return async function authenticate(req, _res, next) {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      return next(new UnauthorizedError('Missing or invalid authorization header'));
    }

    const token = header.slice('Bearer '.length).trim();
    if (!token) {
      return next(new UnauthorizedError('Missing bearer token'));
    }

    let payload;
    try {
      const { secret } = jwtConfigProvider();
      payload = jwt.verify(token, secret);
    } catch {
      return next(new UnauthorizedError('Invalid or expired token'));
    }

    const userId = Number(payload.sub);
    const tokenVersion = payload.tv;
    if (!Number.isInteger(userId) || userId <= 0 || !Number.isInteger(tokenVersion) || tokenVersion < 1) {
      return next(new UnauthorizedError('Invalid or expired token'));
    }

    try {
      const staff = await findStaffAuthState(userId);
      if (!staff) {
        return next(new UnauthorizedError('Invalid or expired token'));
      }
      if (!staff.isActive) {
        return next(new ForbiddenError('Staff account is deactivated'));
      }
      if (!staff.branchIsActive) {
        return next(new ForbiddenError('Hospital branch is inactive'));
      }
      if (Number(staff.tokenVersion) !== Number(tokenVersion)) {
        return next(new UnauthorizedError('Session has been revoked'));
      }

      req.user = {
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

export const authenticate = createAuthenticate();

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
