import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { query as defaultQuery, withTransaction as defaultWithTransaction } from '../config/db.js';
import { getBranchDefaults, getJwtConfig } from '../config/env.js';
import { recordAuditLog as defaultRecordAuditLog } from './audit.service.js';
import { assertStaffBranchAccess } from './branch.service.js';
import { flagAssignedTokensReassignmentInTx } from './doctor.service.js';
import { formatQueueDate } from '../utils/timezone.js';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from '../utils/errors.js';

const BCRYPT_ROUNDS = 10;

export function mapSafeStaffUser(row) {
  if (!row) {
    return null;
  }

  return {
    id: row.id,
    branchId: row.branch_id ?? 1,
    fullName: row.full_name,
    email: row.email,
    role: row.role,
    doctorProfileId: row.doctor_profile_id ?? null,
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
  nowProvider = () => new Date(),
  defaultTimeZoneProvider = () => getBranchDefaults().defaultTimeZone,
} = {}) {
  async function findUserByEmail(email) {
    const rows = await query(
      `SELECT u.id, u.branch_id, u.full_name, u.email, u.password_hash, u.role,
              u.department_id, u.is_active, u.token_version, u.created_at,
              dp.id AS doctor_profile_id,
              d.code AS department_code, d.name AS department_name,
              b.is_active AS branch_is_active
         FROM staff_users u
         LEFT JOIN doctor_profiles dp ON dp.staff_user_id = u.id
         LEFT JOIN departments d ON d.id = u.department_id
         LEFT JOIN branches b ON b.id = u.branch_id
        WHERE u.email = ?
        LIMIT 1`,
      [email.toLowerCase()]
    );
    return rows[0] ?? null;
  }

  async function findUserById(id) {
    const rows = await query(
      `SELECT u.id, u.branch_id, u.full_name, u.email, u.role,
              u.department_id, u.is_active, u.token_version, u.created_at,
              dp.id AS doctor_profile_id,
              d.code AS department_code, d.name AS department_name,
              b.is_active AS branch_is_active
         FROM staff_users u
         LEFT JOIN doctor_profiles dp ON dp.staff_user_id = u.id
         LEFT JOIN departments d ON d.id = u.department_id
         LEFT JOIN branches b ON b.id = u.branch_id
        WHERE u.id = ?
        LIMIT 1`,
      [id]
    );
    return rows[0] ?? null;
  }

  async function revokeSessionsInTx({ targetUserId, action, actor, ipAddress = null }) {
    const actorBranchId = actor?.branchId ?? 1;

    await withTransaction(async (connection) => {
      const [existingRows] = await connection.execute(
        'SELECT id, branch_id FROM staff_users WHERE id = ? LIMIT 1 FOR UPDATE',
        [targetUserId]
      );
      if (existingRows.length === 0) {
        throw new NotFoundError('Staff account not found');
      }
      const targetBranchId = existingRows[0].branch_id ?? 1;
      assertStaffBranchAccess(actorBranchId, targetBranchId);

      await connection.execute(
        'UPDATE staff_users SET token_version = token_version + 1 WHERE id = ?',
        [targetUserId]
      );

      await recordAuditLog(
        {
          branchId: actorBranchId,
          actorUserId: actor.id,
          actorRole: actor.role,
          action,
          entityType: 'staff_user',
          entityId: targetUserId,
          ipAddress,
        },
        connection
      );
    });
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

      if (user.branch_is_active === 0) {
        throw new ForbiddenError('Hospital branch is inactive');
      }

      const branchId = user.branch_id ?? 1;
      const tokenVersion = Number(user.token_version ?? 1);
      const { secret, expiresIn } = jwtConfigProvider();
      const token = jwt.sign(
        {
          sub: user.id,
          tv: tokenVersion,
          branchId,
          role: user.role,
          departmentId: user.department_id ?? null,
          email: user.email,
          fullName: user.full_name,
        },
        secret,
        { expiresIn }
      );

      await recordAuditLog({
        branchId,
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
      if (user.branch_is_active === 0) {
        throw new ForbiddenError('Hospital branch is inactive');
      }
      return mapSafeStaffUser(user);
    },

    async logoutCurrentSession({ actor, ipAddress = null }) {
      await revokeSessionsInTx({
        targetUserId: actor.id,
        action: 'STAFF_LOGOUT',
        actor,
        ipAddress,
      });

      return { message: 'Logged out; all active sessions revoked' };
    },

    async logoutAllSessions({ actor, ipAddress = null }) {
      await revokeSessionsInTx({
        targetUserId: actor.id,
        action: 'STAFF_LOGOUT_ALL',
        actor,
        ipAddress,
      });

      return { message: 'All active sessions revoked' };
    },

    async changeOwnPassword({ currentPassword, newPassword, actor, ipAddress = null }) {
      const actorBranchId = actor.branchId ?? 1;
      const newHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);

      await withTransaction(async (connection) => {
        const [rows] = await connection.execute(
          'SELECT id, branch_id, password_hash, is_active FROM staff_users WHERE id = ? LIMIT 1 FOR UPDATE',
          [actor.id]
        );
        if (rows.length === 0) {
          throw new NotFoundError('Staff account not found');
        }
        if (!rows[0].is_active) {
          throw new ForbiddenError('Staff account is deactivated');
        }

        const matches = await bcrypt.compare(currentPassword, rows[0].password_hash);
        if (!matches) {
          throw new UnauthorizedError('Current password is incorrect');
        }

        await connection.execute(
          'UPDATE staff_users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?',
          [newHash, actor.id]
        );

        await recordAuditLog(
          {
            branchId: actorBranchId,
            actorUserId: actor.id,
            actorRole: actor.role,
            action: 'STAFF_PASSWORD_CHANGED',
            entityType: 'staff_user',
            entityId: actor.id,
            ipAddress,
          },
          connection
        );
      });

      return { message: 'Password changed and all sessions revoked' };
    },

    async listStaffUsers({ branchId = 1 } = {}) {
      const rows = await query(
        `SELECT u.id, u.branch_id, u.full_name, u.email, u.role,
                u.department_id, u.is_active, u.created_at,
                dp.id AS doctor_profile_id,
                d.code AS department_code, d.name AS department_name
           FROM staff_users u
           LEFT JOIN doctor_profiles dp ON dp.staff_user_id = u.id
           LEFT JOIN departments d ON d.id = u.department_id
          WHERE u.branch_id = ?
          ORDER BY u.created_at DESC`,
        [branchId]
      );
      return rows.map(mapSafeStaffUser);
    },

    async createStaffUser({
      fullName,
      email,
      password,
      role,
      departmentId = null,
      specialization = null,
      qualification = null,
      roomNumber = null,
      branchId: requestedBranchId,
      actor,
      ipAddress = null,
    }) {
      const actorBranchId = actor?.branchId ?? 1;
      assertStaffBranchAccess(actorBranchId, requestedBranchId);

      if (role === 'doctor' && (departmentId === null || departmentId === undefined)) {
        throw new ValidationError('Department is required when creating a doctor account');
      }

      const normalizedEmail = email.toLowerCase();
      const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

      try {
        const createdId = await withTransaction(async (connection) => {
          if (departmentId !== null && departmentId !== undefined) {
            const [deptRows] = await connection.execute(
              'SELECT id, branch_id, is_active FROM departments WHERE id = ? LIMIT 1 FOR UPDATE',
              [departmentId]
            );
            if (deptRows.length === 0) {
              throw new NotFoundError('Assigned department not found');
            }
            const deptBranchId = deptRows[0].branch_id ?? 1;
            if (Number(deptBranchId) !== Number(actorBranchId)) {
              throw new ForbiddenError('Assigned department belongs to another branch');
            }
            if (deptRows[0].is_active === 0) {
              throw new ConflictError('Cannot assign staff to an inactive department');
            }
          }

          const [insertResult] = await connection.execute(
            `INSERT INTO staff_users (branch_id, full_name, email, password_hash, role, department_id)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [actorBranchId, fullName, normalizedEmail, passwordHash, role, departmentId ?? null]
          );

          let doctorProfileId = null;
          if (role === 'doctor') {
            const [docInsertResult] = await connection.execute(
              `INSERT INTO doctor_profiles (
                 staff_user_id, branch_id, department_id, specialization,
                 qualification, room_number, availability_status, is_accepting_walk_ins, is_active
               ) VALUES (?, ?, ?, ?, ?, ?, 'off_duty', 1, 1)`,
              [
                insertResult.insertId,
                actorBranchId,
                departmentId,
                specialization ?? null,
                qualification ?? null,
                roomNumber ?? null,
              ]
            );
            doctorProfileId = docInsertResult.insertId;
          }

          await recordAuditLog(
            {
              branchId: actorBranchId,
              actorUserId: actor.id,
              actorRole: actor.role,
              action: 'STAFF_USER_CREATED',
              entityType: 'staff_user',
              entityId: insertResult.insertId,
              metadata: {
                role,
                departmentId: departmentId ?? null,
                doctorProfileId,
              },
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
      const actorBranchId = actor?.branchId ?? 1;
      if (targetUserId === actor.id && !isActive) {
        throw new ConflictError('Cannot deactivate your own account');
      }

      const now = nowProvider();

      await withTransaction(async (connection) => {
        const [branchRows] = await connection.execute(
          'SELECT timezone FROM branches WHERE id = ? LIMIT 1',
          [actorBranchId]
        );
        const timeZone = branchRows[0]?.timezone || defaultTimeZoneProvider();

        const [existingRows] = await connection.execute(
          'SELECT id, branch_id, role, is_active FROM staff_users WHERE id = ? LIMIT 1 FOR UPDATE',
          [targetUserId]
        );
        if (existingRows.length === 0) {
          throw new NotFoundError('Staff account not found');
        }
        const targetBranchId = existingRows[0].branch_id ?? 1;
        assertStaffBranchAccess(actorBranchId, targetBranchId);

        let doctorProfileRow = null;
        if (existingRows[0].role === 'doctor') {
          const [dpRows] = await connection.execute(
            'SELECT id FROM doctor_profiles WHERE staff_user_id = ? LIMIT 1 FOR UPDATE',
            [targetUserId]
          );
          doctorProfileRow = dpRows[0] ?? null;
        }

        await connection.execute(
          'UPDATE staff_users SET is_active = ?, token_version = token_version + 1 WHERE id = ?',
          [isActive ? 1 : 0, targetUserId]
        );

        let flaggedTokensCount = 0;
        if (doctorProfileRow) {
          if (!isActive) {
            await connection.execute(
              `UPDATE doctor_profiles
                  SET is_active = 0,
                      availability_status = 'unavailable',
                      availability_reason = 'Staff account deactivated',
                      availability_updated_at = CURRENT_TIMESTAMP
                WHERE id = ?`,
              [doctorProfileRow.id]
            );
            const queueDate = formatQueueDate(now, timeZone);
            const flaggedIds = await flagAssignedTokensReassignmentInTx(connection, {
              doctorProfileId: doctorProfileRow.id,
              branchId: targetBranchId,
              queueDate,
              reason: 'Staff account deactivated',
            });
            flaggedTokensCount = flaggedIds.length;
          } else {
            await connection.execute(
              'UPDATE doctor_profiles SET is_active = 1 WHERE id = ?',
              [doctorProfileRow.id]
            );
          }
        }

        await recordAuditLog(
          {
            branchId: actorBranchId,
            actorUserId: actor.id,
            actorRole: actor.role,
            action: 'STAFF_USER_STATUS_UPDATED',
            entityType: 'staff_user',
            entityId: targetUserId,
            metadata: {
              isActive,
              doctorProfileId: doctorProfileRow?.id ?? null,
              flaggedTokensCount,
            },
            ipAddress,
          },
          connection
        );
      });

      return mapSafeStaffUser(await findUserById(targetUserId));
    },

    async resetStaffPassword({ targetUserId, newPassword, actor, ipAddress = null }) {
      const actorBranchId = actor?.branchId ?? 1;
      const newHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);

      await withTransaction(async (connection) => {
        const [existingRows] = await connection.execute(
          'SELECT id, branch_id FROM staff_users WHERE id = ? LIMIT 1 FOR UPDATE',
          [targetUserId]
        );
        if (existingRows.length === 0) {
          throw new NotFoundError('Staff account not found');
        }
        const targetBranchId = existingRows[0].branch_id ?? 1;
        assertStaffBranchAccess(actorBranchId, targetBranchId);

        await connection.execute(
          'UPDATE staff_users SET password_hash = ?, token_version = token_version + 1 WHERE id = ?',
          [newHash, targetUserId]
        );

        await recordAuditLog(
          {
            branchId: actorBranchId,
            actorUserId: actor.id,
            actorRole: actor.role,
            action: 'STAFF_PASSWORD_RESET',
            entityType: 'staff_user',
            entityId: targetUserId,
            ipAddress,
          },
          connection
        );
      });

      return mapSafeStaffUser(await findUserById(targetUserId));
    },

    async revokeStaffTokens({ targetUserId, actor, ipAddress = null }) {
      await revokeSessionsInTx({
        targetUserId,
        action: 'STAFF_TOKENS_REVOKED',
        actor,
        ipAddress,
      });

      return { message: 'Staff sessions revoked' };
    },
  };
}

export const authService = createAuthService();
