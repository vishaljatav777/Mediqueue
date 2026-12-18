import { query as defaultQuery, withTransaction as defaultWithTransaction } from '../config/db.js';
import { recordAuditLog as defaultRecordAuditLog } from './audit.service.js';
import { assertStaffBranchAccess, createBranchService } from './branch.service.js';
import { ConflictError, NotFoundError } from '../utils/errors.js';

export function mapDepartment(row) {
  if (!row) {
    return null;
  }

  return {
    id: row.id,
    branchId: row.branch_id ?? 1,
    code: row.code,
    name: row.name,
    assignmentMode: row.assignment_mode ?? 'single_doctor',
    isActive: Boolean(row.is_active),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createDepartmentService({
  query = defaultQuery,
  withTransaction = defaultWithTransaction,
  recordAuditLog = defaultRecordAuditLog,
  branchService = createBranchService({ query }),
} = {}) {
  async function findById(id) {
    const rows = await query(
      `SELECT id, branch_id, code, name, assignment_mode, is_active, created_at, updated_at
         FROM departments
        WHERE id = ?
        LIMIT 1`,
      [id]
    );
    return rows[0] ?? null;
  }

  return {
    async listDepartments({ branchId, branchCode, includeInactive = false } = {}) {
      let targetBranchId = branchId;
      if (targetBranchId === undefined || targetBranchId === null) {
        const branch = await branchService.resolvePublicBranchContext({ branchCode });
        targetBranchId = branch.id;
      }

      const sql = includeInactive
        ? `SELECT id, branch_id, code, name, assignment_mode, is_active, created_at, updated_at
             FROM departments
            WHERE branch_id = ?
            ORDER BY name ASC`
        : `SELECT id, branch_id, code, name, assignment_mode, is_active, created_at, updated_at
             FROM departments
            WHERE branch_id = ? AND is_active = 1
            ORDER BY name ASC`;

      const rows = await query(sql, [targetBranchId]);
      return rows.map(mapDepartment);
    },

    async createDepartment({
      code,
      name,
      assignmentMode = 'single_doctor',
      branchId: requestedBranchId,
      actor,
      ipAddress = null,
    }) {
      const actorBranchId = actor?.branchId ?? 1;
      assertStaffBranchAccess(actorBranchId, requestedBranchId);

      try {
        const createdId = await withTransaction(async (connection) => {
          const [insertResult] = await connection.execute(
            'INSERT INTO departments (branch_id, code, name, assignment_mode) VALUES (?, ?, ?, ?)',
            [actorBranchId, code, name, assignmentMode]
          );

          await recordAuditLog(
            {
              branchId: actorBranchId,
              actorUserId: actor.id,
              actorRole: actor.role,
              action: 'DEPARTMENT_CREATED',
              entityType: 'department',
              entityId: insertResult.insertId,
              metadata: { code, name, assignmentMode },
              ipAddress,
            },
            connection
          );

          return insertResult.insertId;
        });

        return mapDepartment(await findById(createdId));
      } catch (error) {
        if (error?.code === 'ER_DUP_ENTRY') {
          throw new ConflictError(`Department code "${code}" already exists in this branch`);
        }
        throw error;
      }
    },

    async updateDepartment({ id, name, isActive, assignmentMode, actor, ipAddress = null }) {
      const actorBranchId = actor?.branchId ?? 1;

      await withTransaction(async (connection) => {
        const [rows] = await connection.execute(
          'SELECT id, branch_id, name, assignment_mode, is_active FROM departments WHERE id = ? LIMIT 1 FOR UPDATE',
          [id]
        );
        if (rows.length === 0) {
          throw new NotFoundError('Department not found');
        }
        const deptBranchId = rows[0].branch_id ?? 1;
        assertStaffBranchAccess(actorBranchId, deptBranchId);

        const nextName = name !== undefined ? name : rows[0].name;
        const nextActive = isActive !== undefined ? (isActive ? 1 : 0) : rows[0].is_active;
        const nextAssignmentMode =
          assignmentMode !== undefined ? assignmentMode : rows[0].assignment_mode ?? 'single_doctor';

        if (rows[0].assignment_mode === 'multi_doctor' && nextAssignmentMode === 'single_doctor') {
          const [attendingDocs] = await connection.execute(
            `SELECT dp.id
               FROM doctor_profiles dp
               INNER JOIN staff_users su ON su.id = dp.staff_user_id
              WHERE dp.branch_id = ?
                AND dp.department_id = ?
                AND dp.is_active = 1
                AND su.is_active = 1
                AND dp.availability_status IN ('available', 'busy')
              FOR UPDATE`,
            [deptBranchId, id]
          );
          if (attendingDocs.length > 1) {
            throw new ConflictError(
              'Cannot switch department to single_doctor while more than one active attending doctor is available or busy'
            );
          }
        }

        await connection.execute(
          'UPDATE departments SET name = ?, assignment_mode = ?, is_active = ? WHERE id = ?',
          [nextName, nextAssignmentMode, nextActive, id]
        );

        await recordAuditLog(
          {
            branchId: actorBranchId,
            actorUserId: actor.id,
            actorRole: actor.role,
            action: 'DEPARTMENT_UPDATED',
            entityType: 'department',
            entityId: id,
            metadata: {
              name: nextName,
              assignmentMode: nextAssignmentMode,
              isActive: Boolean(nextActive),
            },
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
