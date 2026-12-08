import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { query as defaultQuery, withTransaction as defaultWithTransaction } from '../config/db.js';
import { getJwtConfig } from '../config/env.js';
import { recordAuditLog as defaultRecordAuditLog } from './audit.service.js';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
} from '../utils/errors.js';

const BCRYPT_ROUNDS = 10;

export function mapSafeStaffUser(row) {
  if (!row) {
    return null;
  }

  return {
    id: row.id,
    fullName: row.full_name,
    email: row.email,
    role: row.role,
    departmentId: row.department_id ?? null,
    departmentCode: row.department_code ?? null,
    departmentName: row.department_name ?? null,
    isActive: Boolean(row.is_active),
    createdAt: row.created_at,
  };
}

export function createAuthService({
  query = defaultQuery,
  withTransaction = defaultWithTransaction,
  recordAuditLog = defaultRecordAuditLog,
  jwtConfigProvider = getJwtConfig,
} = {}) {
  async function findUserByEmail(email) {
    const rows = await query(
      `SELECT u.id, u.full_name, u.email, u.password_hash, u.role,
              u.department_id, u.is_active, u.created_at,
              d.code AS department_code, d.name AS department_name
         FROM staff_users u
         LEFT JOIN departments d ON d.id = u.department_id
        WHERE u.email = ?
        LIMIT 1`,
      [email.toLowerCase()]
    );
    return rows[0] ?? null;
  }

  async function findUserById(id) {
    const rows = await query(
      `SELECT u.id, u.full_name, u.email, u.role,
              u.department_id, u.is_active, u.created_at,
              d.code AS department_code, d.name AS department_name
         FROM staff_users u
         LEFT JOIN departments d ON d.id = u.department_id
        WHERE u.id = ?
        LIMIT 1`,
      [id]
    );
    return rows[0] ?? null;
  }

  return {
    async loginStaff({ email, password, ipAddress = null }) {
      const user = await findUserByEmail(email);
      if (!user) {
        throw new UnauthorizedError('Invalid email or password');
      }

      const passwordMatches = await bcrypt.compare(password, user.password_hash);
      if (!passwordMatches) {
        throw new UnauthorizedError('Invalid email or password');
      }

      if (!user.is_active) {
        throw new ForbiddenError('Staff account is deactivated');
      }

      const { secret, expiresIn } = jwtConfigProvider();
      const token = jwt.sign(
        {
          sub: user.id,
          role: user.role,
          departmentId: user.department_id ?? null,
          email: user.email,
          fullName: user.full_name,
        },
        secret,
        { expiresIn }
      );

      await recordAuditLog({
        actorUserId: user.id,
        actorRole: user.role,
        action: 'STAFF_LOGIN',
        entityType: 'staff_user',
        entityId: user.id,
        ipAddress,
      });

      return {
        token,
        user: mapSafeStaffUser(user),
      };
    },

    async getCurrentStaff(userId) {
      const user = await findUserById(userId);
      if (!user) {
        throw new NotFoundError('Staff account not found');
      }
      if (!user.is_active) {
        throw new ForbiddenError('Staff account is deactivated');
      }
      return mapSafeStaffUser(user);
    },

    async listStaffUsers() {
      const rows = await query(
        `SELECT u.id, u.full_name, u.email, u.role,
                u.department_id, u.is_active, u.created_at,
                d.code AS department_code, d.name AS department_name
           FROM staff_users u
           LEFT JOIN departments d ON d.id = u.department_id
          ORDER BY u.created_at DESC`
      );
      return rows.map(mapSafeStaffUser);
    },

    async createStaffUser({ fullName, email, password, role, departmentId = null, actor, ipAddress = null }) {
      const normalizedEmail = email.toLowerCase();
      const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

      try {
        const createdId = await withTransaction(async (connection) => {
          if (departmentId !== null && departmentId !== undefined) {
            const [deptRows] = await connection.execute(
              'SELECT id FROM departments WHERE id = ? LIMIT 1',
              [departmentId]
            );
            if (deptRows.length === 0) {
              throw new NotFoundError('Assigned department not found');
            }
          }

          const [insertResult] = await connection.execute(
            `INSERT INTO staff_users (full_name, email, password_hash, role, department_id)
             VALUES (?, ?, ?, ?, ?)`,
            [fullName, normalizedEmail, passwordHash, role, departmentId ?? null]
          );

          await recordAuditLog(
            {
              actorUserId: actor.id,
              actorRole: actor.role,
              action: 'STAFF_USER_CREATED',
              entityType: 'staff_user',
              entityId: insertResult.insertId,
              metadata: { role, departmentId: departmentId ?? null },
              ipAddress,
            },
            connection
          );

          return insertResult.insertId;
        });

        return mapSafeStaffUser(await findUserById(createdId));
      } catch (error) {
        if (error?.code === 'ER_DUP_ENTRY') {
          throw new ConflictError('A staff user with this email already exists');
        }
        throw error;
      }
    },

    async updateStaffActiveStatus({ targetUserId, isActive, actor, ipAddress = null }) {
      if (targetUserId === actor.id && !isActive) {
        throw new ConflictError('Cannot deactivate your own account');
      }

      await withTransaction(async (connection) => {
        const [existingRows] = await connection.execute(
          'SELECT id, is_active FROM staff_users WHERE id = ? LIMIT 1 FOR UPDATE',
          [targetUserId]
        );
        if (existingRows.length === 0) {
          throw new NotFoundError('Staff account not found');
        }

        await connection.execute(
          'UPDATE staff_users SET is_active = ? WHERE id = ?',
          [isActive ? 1 : 0, targetUserId]
        );

        await recordAuditLog(
          {
            actorUserId: actor.id,
            actorRole: actor.role,
            action: 'STAFF_USER_STATUS_UPDATED',
            entityType: 'staff_user',
            entityId: targetUserId,
            metadata: { isActive },
            ipAddress,
          },
          connection
        );
      });

      return mapSafeStaffUser(await findUserById(targetUserId));
    },
  };
}

export const authService = createAuthService();
