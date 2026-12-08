import { query as defaultQuery, withTransaction as defaultWithTransaction } from '../config/db.js';
import { recordAuditLog as defaultRecordAuditLog } from './audit.service.js';
import { emitPublicQueueUpdate as defaultEmitPublicQueueUpdate } from '../socket/index.js';
import { sanitizePublicToken } from '../socket/sanitizer.js';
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

export function formatUtcDate(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

export function formatTokenNumber(departmentCode, sequenceNumber) {
  return `${departmentCode}-${String(sequenceNumber).padStart(3, '0')}`;
}

export function mapStaffToken(row) {
  if (!row) {
    return null;
  }

  return {
    id: row.id,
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
} = {}) {
  const BASE_SELECT = `
    SELECT t.id, t.department_id, t.queue_date, t.sequence_number, t.token_number,
           t.patient_name, t.patient_phone, t.priority, t.status,
           t.assigned_doctor_id, t.called_at, t.started_at, t.completed_at,
           t.notes, t.created_by, t.created_at, t.updated_at,
           d.code AS department_code, d.name AS department_name,
           doc.full_name AS assigned_doctor_name
      FROM tokens t
      INNER JOIN departments d ON d.id = t.department_id
      LEFT JOIN staff_users doc ON doc.id = t.assigned_doctor_id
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

    let nextDoctorId = tokenRow.assigned_doctor_id;
    if (assignedDoctorId !== undefined) {
      if (assignedDoctorId !== null) {
        const [docRows] = await connection.execute(
          `SELECT id, role, is_active FROM staff_users WHERE id = ? LIMIT 1`,
          [assignedDoctorId]
        );
        if (docRows.length === 0 || docRows[0].role !== 'doctor' || !docRows[0].is_active) {
          throw new NotFoundError('Assigned active doctor not found');
        }
      }
      nextDoctorId = assignedDoctorId;
    } else if (
      actor.role === 'doctor' &&
      !nextDoctorId &&
      (nextStatus === 'called' || nextStatus === 'in_consultation')
    ) {
      nextDoctorId = actor.id;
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
      actor,
      ipAddress = null,
    }) {
      const queueDate = formatUtcDate(nowProvider());

      const createdId = await withTransaction(async (connection) => {
        const [deptRows] = await connection.execute(
          'SELECT id, code, name, is_active FROM departments WHERE id = ? LIMIT 1',
          [departmentId]
        );
        if (deptRows.length === 0) {
          throw new NotFoundError('Department not found');
        }
        if (!deptRows[0].is_active) {
          throw new ConflictError('Cannot issue tokens for an inactive department');
        }

        await connection.execute(
          'INSERT IGNORE INTO queue_counters (department_id, queue_date, last_seq) VALUES (?, ?, 0)',
          [departmentId, queueDate]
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

        const tokenNumber = formatTokenNumber(deptRows[0].code, nextSeq);

        const [insertResult] = await connection.execute(
          `INSERT INTO tokens (
             department_id, queue_date, sequence_number, token_number,
             patient_name, patient_phone, priority, status, notes, created_by
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?)`,
          [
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
            actorUserId: actor.id,
            actorRole: actor.role,
            action: 'TOKEN_ISSUED',
            entityType: 'token',
            entityId: insertResult.insertId,
            metadata: {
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
        departmentId,
        token: createdRow,
      });

      return mapStaffToken(createdRow);
    },

    async callNextToken({ departmentId, actor, ipAddress = null }) {
      assertDoctorDepartmentScope(actor, departmentId);
      const queueDate = formatUtcDate(nowProvider());

      const calledTokenId = await withTransaction(async (connection) => {
        const [rows] = await connection.execute(
          `SELECT id, department_id, queue_date, sequence_number, token_number,
                  priority, status, assigned_doctor_id, notes
             FROM tokens
            WHERE department_id = ?
              AND queue_date = ?
              AND status = 'waiting'
            ORDER BY FIELD(priority, 'emergency', 'priority', 'normal'), sequence_number ASC
            LIMIT 1
            FOR UPDATE`,
          [departmentId, queueDate]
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
      await withTransaction(async (connection) => {
        const [rows] = await connection.execute(
          `SELECT id, department_id, queue_date, sequence_number, token_number,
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
        departmentId: updatedRow.department_id,
        token: updatedRow,
      });

      return mapStaffToken(updatedRow);
    },

    async listStaffTokens({ departmentId, status, date, actor }) {
      const targetDate = date || formatUtcDate(nowProvider());
      let scopedDeptId = departmentId ?? null;

      if (actor?.role === 'doctor' && actor.departmentId) {
        if (scopedDeptId && Number(scopedDeptId) !== Number(actor.departmentId)) {
          throw new ForbiddenError('Doctors can only view tokens in their assigned department');
        }
        scopedDeptId = actor.departmentId;
      }

      const conditions = ['t.queue_date = ?'];
      const params = [targetDate];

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

    async listPublicQueues({ departmentId } = {}) {
      const queueDate = formatUtcDate(nowProvider());
      const conditions = [
        't.queue_date = ?',
        "t.status IN ('waiting', 'called', 'in_consultation')",
        'd.is_active = 1',
      ];
      const params = [queueDate];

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
        queueDate,
        tokens: rows.map(sanitizePublicToken),
      };
    },

    async trackPublicToken({ tokenNumber }) {
      const queueDate = formatUtcDate(nowProvider());
      const rows = await query(
        `${BASE_SELECT}
          WHERE t.queue_date = ? AND t.token_number = ?
          LIMIT 1`,
        [queueDate, tokenNumber]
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
            WHERE department_id = ?
              AND queue_date = ?
              AND status = 'waiting'
              AND (
                FIELD(priority, 'emergency', 'priority', 'normal') < FIELD(?, 'emergency', 'priority', 'normal')
                OR (priority = ? AND sequence_number < ?)
              )`,
          [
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
