import { query as defaultQuery, withTransaction as defaultWithTransaction } from '../config/db.js';
import { recordAuditLog as defaultRecordAuditLog } from './audit.service.js';
import { ConflictError, NotFoundError } from '../utils/errors.js';

export function mapDepartment(row) {
  if (!row) {
    return null;
  }

  return {
    id: row.id,
    code: row.code,
    name: row.name,
    isActive: Boolean(row.is_active),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createDepartmentService({
  query = defaultQuery,
  withTransaction = defaultWithTransaction,
  recordAuditLog = defaultRecordAuditLog,
} = {}) {
  async function findById(id) {
    const rows = await query(
      `SELECT id, code, name, is_active, created_at, updated_at
         FROM departments
        WHERE id = ?
        LIMIT 1`,
      [id]
    );
    return rows[0] ?? null;
  }

  return {
    async listDepartments({ includeInactive = false } = {}) {
      const sql = includeInactive
        ? `SELECT id, code, name, is_active, created_at, updated_at
             FROM departments
            ORDER BY name ASC`
        : `SELECT id, code, name, is_active, created_at, updated_at
             FROM departments
            WHERE is_active = 1
            ORDER BY name ASC`;

      const rows = await query(sql);
      return rows.map(mapDepartment);
    },

    async createDepartment({ code, name, actor, ipAddress = null }) {
      try {
        const createdId = await withTransaction(async (connection) => {
          const [insertResult] = await connection.execute(
            'INSERT INTO departments (code, name) VALUES (?, ?)',
            [code, name]
          );

          await recordAuditLog(
            {
              actorUserId: actor.id,
              actorRole: actor.role,
              action: 'DEPARTMENT_CREATED',
              entityType: 'department',
              entityId: insertResult.insertId,
              metadata: { code, name },
              ipAddress,
            },
            connection
          );

          return insertResult.insertId;
        });

        return mapDepartment(await findById(createdId));
      } catch (error) {
        if (error?.code === 'ER_DUP_ENTRY') {
          throw new ConflictError(`Department code "${code}" already exists`);
        }
        throw error;
      }
    },

    async updateDepartment({ id, name, isActive, actor, ipAddress = null }) {
      await withTransaction(async (connection) => {
        const [rows] = await connection.execute(
          'SELECT id, name, is_active FROM departments WHERE id = ? LIMIT 1 FOR UPDATE',
          [id]
        );
        if (rows.length === 0) {
          throw new NotFoundError('Department not found');
        }

        const nextName = name !== undefined ? name : rows[0].name;
        const nextActive = isActive !== undefined ? (isActive ? 1 : 0) : rows[0].is_active;

        await connection.execute(
          'UPDATE departments SET name = ?, is_active = ? WHERE id = ?',
          [nextName, nextActive, id]
        );

        await recordAuditLog(
          {
            actorUserId: actor.id,
            actorRole: actor.role,
            action: 'DEPARTMENT_UPDATED',
            entityType: 'department',
            entityId: id,
            metadata: { name: nextName, isActive: Boolean(nextActive) },
            ipAddress,
          },
          connection
        );
      });

      return mapDepartment(await findById(id));
    },
  };
}

export const departmentService = createDepartmentService();
