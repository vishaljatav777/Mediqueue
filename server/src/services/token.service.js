import { query as defaultQuery, withTransaction as defaultWithTransaction } from '../config/db.js';
import { getBranchDefaults } from '../config/env.js';
import { recordAuditLog as defaultRecordAuditLog } from './audit.service.js';
import { assertStaffBranchAccess, createBranchService } from './branch.service.js';
import { resolveDoctorAccountWithExecutor } from './doctor.service.js';
import { emitPublicQueueUpdate as defaultEmitPublicQueueUpdate } from '../socket/index.js';
import { sanitizePublicToken } from '../socket/sanitizer.js';
import { formatQueueDate } from '../utils/timezone.js';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../utils/errors.js';

export const ALLOWED_STATUS_TRANSITIONS = Object.freeze({
  waiting: new Set(['called', 'skipped', 'cancelled']),
  called: new Set(['in_consultation', 'skipped', 'cancelled', 'waiting']),
  in_consultation: new Set(['completed', 'cancelled']),
  skipped: new Set(['waiting', 'called', 'cancelled']),
  completed: new Set(),
  cancelled: new Set(),
});

const DOCTOR_ALLOWED_TARGET_STATUSES = new Set([
  'called',
  'in_consultation',
  'completed',
  'skipped',
]);

export function formatTokenNumber(departmentCode, sequenceNumber) {
  return `${departmentCode}-${String(sequenceNumber).padStart(3, '0')}`;
}

export function mapStaffToken(row) {
  if (!row) {
    return null;
  }

  return {
    id: row.id,
    branchId: row.branch_id ?? 1,
    departmentId: row.department_id,
    departmentCode: row.department_code ?? null,
    departmentName: row.department_name ?? null,
    queueDate: row.queue_date instanceof Date ? row.queue_date.toISOString().slice(0, 10) : row.queue_date,
    sequenceNumber: row.sequence_number,
    tokenNumber: row.token_number,
    patientName: row.patient_name,
    patientPhone: row.patient_phone,
    priority: row.priority,
    status: row.status,
    assignedDoctorId: row.assigned_doctor_id ?? null,
    assignedDoctorName: row.assigned_doctor_name ?? null,
    reassignmentRequired: Boolean(row.reassignment_required),
    reassignmentReason: row.reassignment_reason ?? null,
    calledAt: row.called_at ?? null,
    startedAt: row.started_at ?? null,
    completedAt: row.completed_at ?? null,
    notes: row.notes ?? null,
    createdBy: row.created_by ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function assertDoctorDepartmentScope(actor, targetDepartmentId) {
  if (
    actor?.role === 'doctor' &&
    actor.departmentId &&
    Number(actor.departmentId) !== Number(targetDepartmentId)
  ) {
    throw new ForbiddenError('Doctors can only manage tokens in their assigned department');
  }
}

export function createTokenService({
  query = defaultQuery,
  withTransaction = defaultWithTransaction,
  recordAuditLog = defaultRecordAuditLog,
  emitPublicQueueUpdate = defaultEmitPublicQueueUpdate,
  nowProvider = () => new Date(),
  branchService = createBranchService({ query }),
  defaultTimeZoneProvider = () => getBranchDefaults().defaultTimeZone,
  resolveDoctorAccount = async (staffUserId, branchId, connection) => {
    const executor = connection
      ? async (sql, params) => {
          const [rows] = await connection.execute(sql, params);
          return rows;
        }
      : query;
    return resolveDoctorAccountWithExecutor(executor, { staffUserId, branchId });
  },
} = {}) {
  const BASE_SELECT = `
    SELECT t.id, t.branch_id, t.department_id, t.queue_date, t.sequence_number, t.token_number,
           t.patient_name, t.patient_phone, t.priority, t.status,
           t.assigned_doctor_id, t.reassignment_required, t.reassignment_reason,
           t.called_at, t.started_at, t.completed_at,
           t.notes, t.created_by, t.created_at, t.updated_at,
           d.code AS department_code, d.name AS department_name,
           doc.full_name AS assigned_doctor_name
      FROM tokens t
      INNER JOIN departments d ON d.id = t.department_id
      LEFT JOIN doctor_profiles dp ON dp.id = t.assigned_doctor_id
      LEFT JOIN staff_users doc ON doc.id = dp.staff_user_id
  `;

  async function findTokenRowById(id) {
    const rows = await query(`${BASE_SELECT} WHERE t.id = ? LIMIT 1`, [id]);
    return rows[0] ?? null;
  }

  async function applyStatusUpdateInTx(
    connection,
    { tokenRow, nextStatus, assignedDoctorId, notes, actor, ipAddress }
  ) {
    const allowed = ALLOWED_STATUS_TRANSITIONS[tokenRow.status];
    if (!allowed || !allowed.has(nextStatus)) {
      throw new ConflictError(
        `Invalid token status transition from "${tokenRow.status}" to "${nextStatus}"`
      );
    }

    if (actor.role === 'doctor' && !DOCTOR_ALLOWED_TARGET_STATUSES.has(nextStatus)) {
      throw new ForbiddenError(`Doctors cannot transition tokens to "${nextStatus}"`);
    }

    const tokenBranchId = tokenRow.branch_id ?? 1;
    let nextDoctorId = tokenRow.assigned_doctor_id;
    if (assignedDoctorId !== undefined) {
      if (assignedDoctorId !== null) {
        const [docRows] = await connection.execute(
          `SELECT dp.id, dp.branch_id, dp.department_id, dp.is_active,
                  su.role, su.is_active AS staff_is_active
             FROM doctor_profiles dp
             INNER JOIN staff_users su ON su.id = dp.staff_user_id
            WHERE dp.id = ?
            LIMIT 1`,
          [assignedDoctorId]
        );
        if (
          docRows.length === 0 ||
          docRows[0].role !== 'doctor' ||
          !docRows[0].is_active ||
          !docRows[0].staff_is_active ||
          Number(docRows[0].branch_id ?? 1) !== Number(tokenBranchId) ||
          Number(docRows[0].department_id) !== Number(tokenRow.department_id)
        ) {
          throw new NotFoundError('Assigned active doctor profile not found in this department and branch');
        }
      }
      nextDoctorId = assignedDoctorId;
    } else if (
      actor.role === 'doctor' &&
      !nextDoctorId &&
      (nextStatus === 'called' || nextStatus === 'in_consultation')
    ) {
      const doctorAccount = await resolveDoctorAccount(actor.id, tokenBranchId, connection);
      nextDoctorId = doctorAccount.doctorProfileId;
    }

    const nextNotes = notes !== undefined ? notes : tokenRow.notes;

    const setCalledAt = nextStatus === 'called' ? 'COALESCE(called_at, CURRENT_TIMESTAMP)' : 'called_at';
    const setStartedAt =
      nextStatus === 'in_consultation' ? 'COALESCE(started_at, CURRENT_TIMESTAMP)' : 'started_at';
    const setCompletedAt =
      nextStatus === 'completed' ? 'COALESCE(completed_at, CURRENT_TIMESTAMP)' : 'completed_at';

    await connection.execute(
      `UPDATE tokens
          SET status = ?,
              assigned_doctor_id = ?,
              notes = ?,
              called_at = ${setCalledAt},
              started_at = ${setStartedAt},
              completed_at = ${setCompletedAt}
        WHERE id = ?`,
      [nextStatus, nextDoctorId ?? null, nextNotes ?? null, tokenRow.id]
    );

    await recordAuditLog(
      {
        branchId: tokenBranchId,
        actorUserId: actor.id,
        actorRole: actor.role,
        action: 'TOKEN_STATUS_UPDATED',
        entityType: 'token',
        entityId: tokenRow.id,
        metadata: {
          tokenNumber: tokenRow.token_number,
          previousStatus: tokenRow.status,
          nextStatus,
          assignedDoctorId: nextDoctorId ?? null,
        },
        ipAddress,
      },
      connection
    );
  }

  return {
    async issueToken({
      departmentId,
      patientName,
      patientPhone,
      priority = 'normal',
      notes = null,
      branchId: requestedBranchId,
      actor,
      ipAddress = null,
    }) {
      const actorBranchId = actor?.branchId ?? 1;
      assertStaffBranchAccess(actorBranchId, requestedBranchId);

      // Single consistent timestamp captured once per token issuance transaction
      const issuedAt = nowProvider();

      const createdId = await withTransaction(async (connection) => {
        const [deptRows] = await connection.execute(
          `SELECT d.id, d.branch_id, d.code, d.name, d.is_active,
                  b.timezone AS branch_timezone, b.is_active AS branch_is_active
             FROM departments d
             LEFT JOIN branches b ON b.id = d.branch_id
            WHERE d.id = ?
            LIMIT 1
            FOR UPDATE OF d`,
          [departmentId]
        );
        if (deptRows.length === 0) {
          throw new NotFoundError('Department not found');
        }

        const dept = deptRows[0];
        const deptBranchId = dept.branch_id ?? 1;
        assertStaffBranchAccess(actorBranchId, deptBranchId);

        if (dept.branch_is_active === 0) {
          throw new ConflictError('Cannot issue tokens for an inactive branch');
        }
        if (!dept.is_active) {
          throw new ConflictError('Cannot issue tokens for an inactive department');
        }

        const timeZone = dept.branch_timezone || defaultTimeZoneProvider();
        const queueDate = formatQueueDate(issuedAt, timeZone);

        await connection.execute(
          'INSERT IGNORE INTO queue_counters (branch_id, department_id, queue_date, last_seq) VALUES (?, ?, ?, 0)',
          [deptBranchId, departmentId, queueDate]
        );

        const [counterRows] = await connection.execute(
          'SELECT last_seq FROM queue_counters WHERE department_id = ? AND queue_date = ? FOR UPDATE',
          [departmentId, queueDate]
        );

        const nextSeq = Number(counterRows[0]?.last_seq ?? 0) + 1;
        await connection.execute(
          'UPDATE queue_counters SET last_seq = ? WHERE department_id = ? AND queue_date = ?',
          [nextSeq, departmentId, queueDate]
        );

        const tokenNumber = formatTokenNumber(dept.code, nextSeq);

        const [insertResult] = await connection.execute(
          `INSERT INTO tokens (
             branch_id, department_id, queue_date, sequence_number, token_number,
             patient_name, patient_phone, priority, status, notes, created_by
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?)`,
          [
            deptBranchId,
            departmentId,
            queueDate,
            nextSeq,
            tokenNumber,
            patientName,
            patientPhone,
            priority,
            notes ?? null,
            actor.id,
          ]
        );

        await recordAuditLog(
          {
            branchId: deptBranchId,
            actorUserId: actor.id,
            actorRole: actor.role,
            action: 'TOKEN_ISSUED',
            entityType: 'token',
            entityId: insertResult.insertId,
            metadata: {
              branchId: deptBranchId,
              departmentId,
              queueDate,
              tokenNumber,
              priority,
            },
            ipAddress,
          },
          connection
        );

        return insertResult.insertId;
      });

      const createdRow = await findTokenRowById(createdId);
      emitPublicQueueUpdate('queue:token_issued', {
        branchId: createdRow.branch_id ?? actorBranchId,
        departmentId,
        token: createdRow,
      });

      return mapStaffToken(createdRow);
    },

    async callNextToken({ departmentId, branchId: requestedBranchId, actor, ipAddress = null }) {
      const actorBranchId = actor?.branchId ?? 1;
      assertStaffBranchAccess(actorBranchId, requestedBranchId);
      assertDoctorDepartmentScope(actor, departmentId);

      const now = nowProvider();

      const calledTokenId = await withTransaction(async (connection) => {
        const [deptRows] = await connection.execute(
          `SELECT d.id, d.branch_id, d.is_active, b.timezone AS branch_timezone, b.is_active AS branch_is_active
             FROM departments d
             LEFT JOIN branches b ON b.id = d.branch_id
            WHERE d.id = ?
            LIMIT 1`,
          [departmentId]
        );
        if (deptRows.length === 0) {
          throw new NotFoundError('Department not found');
        }
        const deptBranchId = deptRows[0].branch_id ?? 1;
        assertStaffBranchAccess(actorBranchId, deptBranchId);
        if (deptRows[0].branch_is_active === 0) {
          throw new ConflictError('Hospital branch is inactive');
        }

        const timeZone = deptRows[0].branch_timezone || defaultTimeZoneProvider();
        const queueDate = formatQueueDate(now, timeZone);

        const [rows] = await connection.execute(
          `SELECT id, branch_id, department_id, queue_date, sequence_number, token_number,
                  priority, status, assigned_doctor_id, notes
             FROM tokens
            WHERE branch_id = ?
              AND department_id = ?
              AND queue_date = ?
              AND status = 'waiting'
            ORDER BY FIELD(priority, 'emergency', 'priority', 'normal'), sequence_number ASC
            LIMIT 1
            FOR UPDATE`,
          [deptBranchId, departmentId, queueDate]
        );

        if (rows.length === 0) {
          throw new NotFoundError('No waiting tokens in this department queue');
        }

        await applyStatusUpdateInTx(connection, {
          tokenRow: rows[0],
          nextStatus: 'called',
          assignedDoctorId: undefined,
          notes: undefined,
          actor,
          ipAddress,
        });

        return rows[0].id;
      });

      const updatedRow = await findTokenRowById(calledTokenId);
      emitPublicQueueUpdate('queue:token_updated', {
        branchId: updatedRow.branch_id ?? actorBranchId,
        departmentId: updatedRow.department_id,
        token: updatedRow,
      });

      return mapStaffToken(updatedRow);
    },

    async updateTokenStatus({
      tokenId,
      status,
      assignedDoctorId,
      notes,
      actor,
      ipAddress = null,
    }) {
      const actorBranchId = actor?.branchId ?? 1;

      await withTransaction(async (connection) => {
        const [rows] = await connection.execute(
          `SELECT id, branch_id, department_id, queue_date, sequence_number, token_number,
                  priority, status, assigned_doctor_id, notes
             FROM tokens
            WHERE id = ?
            LIMIT 1
            FOR UPDATE`,
          [tokenId]
        );

        if (rows.length === 0) {
          throw new NotFoundError('Token not found');
        }

        assertStaffBranchAccess(actorBranchId, rows[0].branch_id ?? 1);
        assertDoctorDepartmentScope(actor, rows[0].department_id);

        await applyStatusUpdateInTx(connection, {
          tokenRow: rows[0],
          nextStatus: status,
          assignedDoctorId,
          notes,
          actor,
          ipAddress,
        });
      });

      const updatedRow = await findTokenRowById(tokenId);
      emitPublicQueueUpdate('queue:token_updated', {
        branchId: updatedRow.branch_id ?? actorBranchId,
        departmentId: updatedRow.department_id,
        token: updatedRow,
      });

      return mapStaffToken(updatedRow);
    },

    async listStaffTokens({ branchId: requestedBranchId, departmentId, status, date, actor }) {
      const actorBranchId = actor?.branchId ?? 1;
      assertStaffBranchAccess(actorBranchId, requestedBranchId);

      let targetDate = date;
      if (!targetDate) {
        const branch = await branchService.getActiveBranchById(actorBranchId);
        targetDate = formatQueueDate(nowProvider(), branch.timezone);
      }

      let scopedDeptId = departmentId ?? null;

      if (actor?.role === 'doctor' && actor.departmentId) {
        if (scopedDeptId && Number(scopedDeptId) !== Number(actor.departmentId)) {
          throw new ForbiddenError('Doctors can only view tokens in their assigned department');
        }
        scopedDeptId = actor.departmentId;
      }

      const conditions = ['t.branch_id = ?', 't.queue_date = ?'];
      const params = [actorBranchId, targetDate];

      if (scopedDeptId) {
        conditions.push('t.department_id = ?');
        params.push(scopedDeptId);
      }
      if (status) {
        conditions.push('t.status = ?');
        params.push(status);
      }

      const rows = await query(
        `${BASE_SELECT}
          WHERE ${conditions.join(' AND ')}
          ORDER BY FIELD(t.status, 'in_consultation', 'called', 'waiting', 'skipped', 'completed', 'cancelled'),
                   FIELD(t.priority, 'emergency', 'priority', 'normal'),
                   t.sequence_number ASC`,
        params
      );

      return rows.map(mapStaffToken);
    },

    async listPublicQueues({ branchId, branchCode, departmentId } = {}) {
      const branch = await branchService.resolvePublicBranchContext({ branchId, branchCode });
      const queueDate = formatQueueDate(nowProvider(), branch.timezone);
      const conditions = [
        't.branch_id = ?',
        't.queue_date = ?',
        "t.status IN ('waiting', 'called', 'in_consultation')",
        'd.is_active = 1',
      ];
      const params = [branch.id, queueDate];

      if (departmentId) {
        conditions.push('t.department_id = ?');
        params.push(departmentId);
      }

      const rows = await query(
        `${BASE_SELECT}
          WHERE ${conditions.join(' AND ')}
          ORDER BY FIELD(t.status, 'in_consultation', 'called', 'waiting'),
                   FIELD(t.priority, 'emergency', 'priority', 'normal'),
                   t.sequence_number ASC`,
        params
      );

      return {
        branchId: branch.id,
        branchCode: branch.code,
        queueDate,
        tokens: rows.map(sanitizePublicToken),
      };
    },

    async trackPublicToken({ branchId, branchCode, tokenNumber }) {
      const branch = await branchService.resolvePublicBranchContext({ branchId, branchCode });
      const queueDate = formatQueueDate(nowProvider(), branch.timezone);
      const rows = await query(
        `${BASE_SELECT}
          WHERE t.branch_id = ? AND t.queue_date = ? AND t.token_number = ?
          LIMIT 1`,
        [branch.id, queueDate, tokenNumber]
      );

      if (rows.length === 0) {
        throw new NotFoundError(`Token "${tokenNumber}" was not found for today`);
      }

      const tokenRow = rows[0];
      let aheadCount = 0;

      if (tokenRow.status === 'waiting') {
        const countRows = await query(
          `SELECT COUNT(*) AS ahead_count
             FROM tokens
            WHERE branch_id = ?
              AND department_id = ?
              AND queue_date = ?
              AND status = 'waiting'
              AND (
                FIELD(priority, 'emergency', 'priority', 'normal') < FIELD(?, 'emergency', 'priority', 'normal')
                OR (priority = ? AND sequence_number < ?)
              )`,
          [
            branch.id,
            tokenRow.department_id,
            queueDate,
            tokenRow.priority,
            tokenRow.priority,
            tokenRow.sequence_number,
          ]
        );
        aheadCount = Number(countRows[0]?.ahead_count ?? 0);
      }

      return {
        token: sanitizePublicToken(tokenRow),
        aheadCount,
      };
    },
  };
}

export const tokenService = createTokenService();
