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
  ValidationError,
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

const RECEPTIONIST_FORBIDDEN_TARGET_STATUSES = new Set(['in_consultation', 'completed']);
const REASSIGNABLE_TOKEN_STATUSES = new Set(['waiting', 'called', 'skipped']);
const EXPLICIT_ASSIGNMENT_ALLOWED_AVAILABILITIES = new Set(['available', 'busy']);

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
    preferredDoctorId: row.preferred_doctor_id ?? null,
    preferredDoctorName: row.preferred_doctor_name ?? null,
    assignmentSource: row.assignment_source ?? (row.assigned_doctor_id ? 'manual' : 'unassigned'),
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

export function mapTokenReassignment(row) {
  if (!row) {
    return null;
  }

  return {
    id: row.id,
    branchId: row.branch_id,
    tokenId: row.token_id,
    departmentId: row.department_id,
    fromDoctorId: row.from_doctor_id ?? null,
    fromDoctorName: row.from_doctor_name ?? null,
    toDoctorId: row.to_doctor_id,
    toDoctorName: row.to_doctor_name ?? null,
    reassignedBy: row.reassigned_by,
    reassignedByName: row.reassigned_by_name ?? null,
    reason: row.reason,
    createdAt: row.created_at,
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
           t.assigned_doctor_id, t.preferred_doctor_id, t.assignment_source,
           t.reassignment_required, t.reassignment_reason,
           t.called_at, t.started_at, t.completed_at,
           t.notes, t.created_by, t.created_at, t.updated_at,
           d.code AS department_code, d.name AS department_name,
           doc.full_name AS assigned_doctor_name,
           pref_doc.full_name AS preferred_doctor_name
      FROM tokens t
      INNER JOIN departments d ON d.id = t.department_id
      LEFT JOIN doctor_profiles dp ON dp.id = t.assigned_doctor_id
      LEFT JOIN staff_users doc ON doc.id = dp.staff_user_id
      LEFT JOIN doctor_profiles pdp ON pdp.id = t.preferred_doctor_id
      LEFT JOIN staff_users pref_doc ON pref_doc.id = pdp.staff_user_id
  `;

  async function findTokenRowById(id) {
    const rows = await query(`${BASE_SELECT} WHERE t.id = ? LIMIT 1`, [id]);
    return rows[0] ?? null;
  }

  async function lockAndValidateDepartmentInTx(
    connection,
    { departmentId, actorBranchId, requireActive = true }
  ) {
    const [deptRows] = await connection.execute(
      `SELECT d.id, d.branch_id, d.code, d.name, d.assignment_mode, d.is_active,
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
      throw new ConflictError('Hospital branch is inactive');
    }
    if (requireActive && !dept.is_active) {
      throw new ConflictError('Cannot issue tokens for an inactive department');
    }

    return {
      dept,
      deptBranchId,
      assignmentMode: dept.assignment_mode ?? 'single_doctor',
      timeZone: dept.branch_timezone || defaultTimeZoneProvider(),
    };
  }

  async function lockAndValidateExplicitDoctorInTx(
    connection,
    {
      doctorProfileId,
      branchId,
      departmentId,
      label = 'Doctor',
      requireWalkIn = true,
      requireAvailableOnly = false,
    }
  ) {
    const [docRows] = await connection.execute(
      `SELECT dp.id, dp.staff_user_id, dp.branch_id, dp.department_id,
              dp.availability_status, dp.is_accepting_walk_ins, dp.is_active,
              su.role, su.is_active AS staff_is_active
         FROM doctor_profiles dp
         INNER JOIN staff_users su ON su.id = dp.staff_user_id
        WHERE dp.id = ?
        LIMIT 1
        FOR UPDATE`,
      [doctorProfileId]
    );
    if (docRows.length === 0) {
      throw new NotFoundError(`${label} profile not found`);
    }

    const doc = docRows[0];
    if (Number(doc.branch_id ?? 1) !== Number(branchId)) {
      throw new ForbiddenError(`${label} belongs to another hospital branch`);
    }
    if (Number(doc.department_id) !== Number(departmentId)) {
      throw new ConflictError(`${label} does not belong to the selected department`);
    }
    if (doc.role !== 'doctor' || !doc.is_active || !doc.staff_is_active) {
      throw new ConflictError(`${label} account is inactive`);
    }
    if (requireWalkIn && !doc.is_accepting_walk_ins) {
      throw new ConflictError(`${label} is not accepting walk-in patients`);
    }

    if (requireAvailableOnly) {
      if (doc.availability_status !== 'available') {
        throw new ConflictError(
          `${label} must have availability_status "available" (currently "${doc.availability_status}")`
        );
      }
    } else if (!EXPLICIT_ASSIGNMENT_ALLOWED_AVAILABILITIES.has(doc.availability_status)) {
      throw new ConflictError(
        `${label} is currently unavailable (${doc.availability_status})`
      );
    }

    return doc;
  }

  async function resolveIssuanceDoctorsInTx(
    connection,
    { deptBranchId, departmentId, assignmentMode, queueDate, preferredDoctorId, assignedDoctorId }
  ) {
    const hasPreferred = preferredDoctorId !== undefined && preferredDoctorId !== null;
    const hasManualOverride = assignedDoctorId !== undefined && assignedDoctorId !== null;

    // Lock distinct explicit doctor IDs in ascending dp.id order before validating
    if (hasPreferred && hasManualOverride) {
      const sortedIds =
        Number(preferredDoctorId) <= Number(assignedDoctorId)
          ? [preferredDoctorId, assignedDoctorId]
          : [assignedDoctorId, preferredDoctorId];
      for (const id of new Set(sortedIds)) {
        await connection.execute(
          'SELECT id FROM doctor_profiles WHERE id = ? LIMIT 1 FOR UPDATE',
          [id]
        );
      }
    }

    if (hasManualOverride) {
      await lockAndValidateExplicitDoctorInTx(connection, {
        doctorProfileId: assignedDoctorId,
        branchId: deptBranchId,
        departmentId,
        label: 'Assigned doctor',
        requireWalkIn: true,
        requireAvailableOnly: false,
      });

      if (hasPreferred && Number(preferredDoctorId) !== Number(assignedDoctorId)) {
        const [prefRows] = await connection.execute(
          `SELECT dp.id, dp.branch_id, dp.department_id
             FROM doctor_profiles dp
             INNER JOIN staff_users su ON su.id = dp.staff_user_id
            WHERE dp.id = ?
            LIMIT 1`,
          [preferredDoctorId]
        );
        if (prefRows.length === 0) {
          throw new NotFoundError('Preferred doctor profile not found');
        }
        if (Number(prefRows[0].branch_id ?? 1) !== Number(deptBranchId)) {
          throw new ForbiddenError('Preferred doctor belongs to another hospital branch');
        }
        if (Number(prefRows[0].department_id) !== Number(departmentId)) {
          throw new ConflictError('Preferred doctor does not belong to the selected department');
        }
      }

      return {
        assignedDoctorId,
        preferredDoctorId: hasPreferred ? preferredDoctorId : null,
        assignmentSource: 'manual',
        override: Boolean(hasPreferred && Number(preferredDoctorId) !== Number(assignedDoctorId)),
      };
    }

    if (hasPreferred) {
      await lockAndValidateExplicitDoctorInTx(connection, {
        doctorProfileId: preferredDoctorId,
        branchId: deptBranchId,
        departmentId,
        label: 'Preferred doctor',
        requireWalkIn: true,
        requireAvailableOnly: false,
      });

      return {
        assignedDoctorId: preferredDoctorId,
        preferredDoctorId,
        assignmentSource: 'preferred',
        override: false,
      };
    }

    // Automatic least-loaded assignment (only active 'available' doctors accepting walk-ins)
    const [candidateResult] = await connection.execute(
      `SELECT dp.id
         FROM doctor_profiles dp
         INNER JOIN staff_users su ON su.id = dp.staff_user_id
        WHERE dp.branch_id = ?
          AND dp.department_id = ?
          AND dp.is_active = 1
          AND su.is_active = 1
          AND dp.availability_status = 'available'
          AND dp.is_accepting_walk_ins = 1
        ORDER BY dp.id ASC
        FOR UPDATE`,
      [deptBranchId, departmentId]
    );
    const candidates = Array.isArray(candidateResult) ? candidateResult : [];

    if (candidates.length === 0) {
      if (assignmentMode === 'multi_doctor') {
        throw new ConflictError(
          'No available doctor accepting walk-ins in this multi-doctor department'
        );
      }

      return {
        assignedDoctorId: null,
        preferredDoctorId: null,
        assignmentSource: 'unassigned',
        override: false,
      };
    }

    const candidateIds = candidates.map((c) => c.id);
    const placeholders = candidateIds.map(() => '?').join(', ');
    const [loadResult] = await connection.execute(
      `SELECT assigned_doctor_id, COUNT(*) AS active_count
         FROM tokens
        WHERE branch_id = ?
          AND department_id = ?
          AND queue_date = ?
          AND status IN ('waiting', 'called', 'in_consultation')
          AND assigned_doctor_id IN (${placeholders})
        GROUP BY assigned_doctor_id`,
      [deptBranchId, departmentId, queueDate, ...candidateIds]
    );
    const loadMap = new Map();
    if (Array.isArray(loadResult)) {
      for (const row of loadResult) {
        loadMap.set(Number(row.assigned_doctor_id), Number(row.active_count));
      }
    }

    let selectedId = candidateIds[0];
    let lowestLoad = loadMap.get(Number(selectedId)) ?? 0;
    for (const candidateId of candidateIds.slice(1)) {
      const candidateLoad = loadMap.get(Number(candidateId)) ?? 0;
      if (
        candidateLoad < lowestLoad ||
        (candidateLoad === lowestLoad && Number(candidateId) < Number(selectedId))
      ) {
        selectedId = candidateId;
        lowestLoad = candidateLoad;
      }
    }

    return {
      assignedDoctorId: selectedId,
      preferredDoctorId: null,
      assignmentSource: 'auto',
      override: false,
    };
  }

  async function applyStatusUpdateInTx(
    connection,
    {
      tokenRow,
      nextStatus,
      notes,
      actor,
      ipAddress,
      assignmentMode = 'single_doctor',
      resolvedDoctorAccount = null,
    }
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

    if (actor.role === 'receptionist' && RECEPTIONIST_FORBIDDEN_TARGET_STATUSES.has(nextStatus)) {
      throw new ForbiddenError(`Receptionists cannot transition tokens to "${nextStatus}"`);
    }

    if (tokenRow.reassignment_required && nextStatus !== 'cancelled') {
      throw new ConflictError('Token requires receptionist reassignment before queue progression');
    }

    const tokenBranchId = tokenRow.branch_id ?? 1;
    let nextDoctorId = tokenRow.assigned_doctor_id;

    if (actor.role === 'doctor') {
      const doctorAccount =
        resolvedDoctorAccount || (await resolveDoctorAccount(actor.id, tokenBranchId, connection));

      if (tokenRow.assigned_doctor_id !== null && tokenRow.assigned_doctor_id !== undefined) {
        if (Number(tokenRow.assigned_doctor_id) !== Number(doctorAccount.doctorProfileId)) {
          throw new ForbiddenError('Doctors can only update tokens assigned to their doctor profile');
        }
      } else {
        if (assignmentMode === 'multi_doctor') {
          throw new ForbiddenError(
            'Unassigned tokens cannot be directly progressed by a doctor in a multi-doctor department'
          );
        }
        if (nextStatus === 'called' || nextStatus === 'in_consultation') {
          nextDoctorId = doctorAccount.doctorProfileId;
        }
      }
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
      preferredDoctorId = null,
      assignedDoctorId = null,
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
        // Canonical lock order: departments -> doctor_profiles -> queue_counters -> tokens -> audit_logs
        const { dept, deptBranchId, assignmentMode, timeZone } = await lockAndValidateDepartmentInTx(
          connection,
          {
            departmentId,
            actorBranchId,
            requireActive: true,
          }
        );

        const queueDate = formatQueueDate(issuedAt, timeZone);

        const assignment = await resolveIssuanceDoctorsInTx(connection, {
          deptBranchId,
          departmentId,
          assignmentMode,
          queueDate,
          preferredDoctorId,
          assignedDoctorId,
        });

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
             patient_name, patient_phone, priority, status,
             assigned_doctor_id, preferred_doctor_id, assignment_source, notes, created_by
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?, ?, ?, ?)`,
          [
            deptBranchId,
            departmentId,
            queueDate,
            nextSeq,
            tokenNumber,
            patientName,
            patientPhone,
            priority,
            assignment.assignedDoctorId ?? null,
            assignment.preferredDoctorId ?? null,
            assignment.assignmentSource,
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
              assignedDoctorId: assignment.assignedDoctorId ?? null,
              preferredDoctorId: assignment.preferredDoctorId ?? null,
              assignmentSource: assignment.assignmentSource,
              override: assignment.override,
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

    async callNextToken({
      departmentId,
      doctorId = null,
      branchId: requestedBranchId,
      actor,
      ipAddress = null,
    }) {
      const actorBranchId = actor?.branchId ?? 1;
      assertStaffBranchAccess(actorBranchId, requestedBranchId);
      assertDoctorDepartmentScope(actor, departmentId);

      const now = nowProvider();

      const calledTokenId = await withTransaction(async (connection) => {
        // Canonical lock order: departments -> doctor_profiles -> tokens -> audit_logs
        const { deptBranchId, assignmentMode, timeZone } = await lockAndValidateDepartmentInTx(
          connection,
          {
            departmentId,
            actorBranchId,
            requireActive: false,
          }
        );

        const queueDate = formatQueueDate(now, timeZone);

        let resolvedDoctorAccount = null;
        let filterSql = '';
        const filterParams = [deptBranchId, departmentId, queueDate];

        if (actor.role === 'doctor') {
          resolvedDoctorAccount = await resolveDoctorAccount(actor.id, deptBranchId, connection);
          if (Number(resolvedDoctorAccount.departmentId) !== Number(departmentId)) {
            throw new ForbiddenError('Doctors can only call patients in their assigned department');
          }
          if (resolvedDoctorAccount.availabilityStatus !== 'available') {
            throw new ConflictError(
              `Doctor must have availability_status "available" to call next patient (currently "${resolvedDoctorAccount.availabilityStatus}")`
            );
          }

          if (assignmentMode === 'multi_doctor') {
            filterSql = 'AND assigned_doctor_id = ? AND reassignment_required = 0';
            filterParams.push(resolvedDoctorAccount.doctorProfileId);
          } else {
            filterSql =
              'AND (assigned_doctor_id = ? OR assigned_doctor_id IS NULL) AND reassignment_required = 0';
            filterParams.push(resolvedDoctorAccount.doctorProfileId);
          }
        } else {
          if (assignmentMode === 'multi_doctor' && !doctorId) {
            throw new ValidationError(
              'doctorId is required when calling next patient in a multi-doctor department'
            );
          }

          if (doctorId) {
            await lockAndValidateExplicitDoctorInTx(connection, {
              doctorProfileId: doctorId,
              branchId: deptBranchId,
              departmentId,
              label: 'Target doctor',
              requireWalkIn: false,
              requireAvailableOnly: true,
            });
            filterSql = 'AND assigned_doctor_id = ? AND reassignment_required = 0';
            filterParams.push(doctorId);
          } else {
            filterSql = 'AND reassignment_required = 0';
          }
        }

        const [rows] = await connection.execute(
          `SELECT id, branch_id, department_id, queue_date, sequence_number, token_number,
                  priority, status, assigned_doctor_id, preferred_doctor_id, assignment_source,
                  reassignment_required, notes
             FROM tokens
            WHERE branch_id = ?
              AND department_id = ?
              AND queue_date = ?
              AND status = 'waiting'
              ${filterSql}
            ORDER BY FIELD(priority, 'emergency', 'priority', 'normal'), sequence_number ASC
            LIMIT 1
            FOR UPDATE`,
          filterParams
        );

        if (rows.length === 0) {
          throw new NotFoundError('No waiting tokens eligible to call for this queue');
        }

        await applyStatusUpdateInTx(connection, {
          tokenRow: rows[0],
          nextStatus: 'called',
          notes: undefined,
          actor,
          ipAddress,
          assignmentMode,
          resolvedDoctorAccount,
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
      if (assignedDoctorId !== undefined) {
        throw new ValidationError(
          'Use PATCH /api/tokens/:id/reassign with a reason to change doctor assignment'
        );
      }

      const actorBranchId = actor?.branchId ?? 1;

      await withTransaction(async (connection) => {
        // Non-locking metadata read first so canonical lock order (departments -> doctor_profiles -> tokens) holds
        const [metaRows] = await connection.execute(
          'SELECT id, branch_id, department_id, status FROM tokens WHERE id = ? LIMIT 1',
          [tokenId]
        );
        if (metaRows.length === 0) {
          throw new NotFoundError('Token not found');
        }
        assertStaffBranchAccess(actorBranchId, metaRows[0].branch_id ?? 1);
        assertDoctorDepartmentScope(actor, metaRows[0].department_id);

        if (actor.role === 'doctor' && !DOCTOR_ALLOWED_TARGET_STATUSES.has(status)) {
          throw new ForbiddenError(`Doctors cannot transition tokens to "${status}"`);
        }
        if (actor.role === 'receptionist' && RECEPTIONIST_FORBIDDEN_TARGET_STATUSES.has(status)) {
          throw new ForbiddenError(`Receptionists cannot transition tokens to "${status}"`);
        }

        const { assignmentMode } = await lockAndValidateDepartmentInTx(connection, {
          departmentId: metaRows[0].department_id,
          actorBranchId,
          requireActive: false,
        });

        let resolvedDoctorAccount = null;
        if (actor.role === 'doctor' && ALLOWED_STATUS_TRANSITIONS[metaRows[0].status]?.has(status)) {
          resolvedDoctorAccount = await resolveDoctorAccount(actor.id, actorBranchId, connection);
          if (Number(resolvedDoctorAccount.departmentId) !== Number(metaRows[0].department_id)) {
            throw new ForbiddenError('Doctors can only manage tokens in their assigned department');
          }
        }

        const [rows] = await connection.execute(
          `SELECT id, branch_id, department_id, queue_date, sequence_number, token_number,
                  priority, status, assigned_doctor_id, preferred_doctor_id, assignment_source,
                  reassignment_required, notes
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
          notes,
          actor,
          ipAddress,
          assignmentMode,
          resolvedDoctorAccount,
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

    async reassignToken({ tokenId, toDoctorId, reason, actor, ipAddress = null }) {
      const actorBranchId = actor?.branchId ?? 1;
      if (actor?.role === 'doctor') {
        throw new ForbiddenError('Doctors cannot manually reassign tokens');
      }

      const reassignmentId = await withTransaction(async (connection) => {
        // Non-locking metadata read so canonical lock order (departments -> doctor_profiles -> tokens) holds
        const [metaRows] = await connection.execute(
          'SELECT id, branch_id, department_id, assigned_doctor_id FROM tokens WHERE id = ? LIMIT 1',
          [tokenId]
        );
        if (metaRows.length === 0) {
          throw new NotFoundError('Token not found');
        }

        const tokenBranchId = metaRows[0].branch_id ?? 1;
        const tokenDeptId = metaRows[0].department_id;
        assertStaffBranchAccess(actorBranchId, tokenBranchId);

        await lockAndValidateDepartmentInTx(connection, {
          departmentId: tokenDeptId,
          actorBranchId,
          requireActive: false,
        });

        await lockAndValidateExplicitDoctorInTx(connection, {
          doctorProfileId: toDoctorId,
          branchId: tokenBranchId,
          departmentId: tokenDeptId,
          label: 'Target doctor',
          requireWalkIn: true,
          requireAvailableOnly: false,
        });

        const [tokenRows] = await connection.execute(
          `SELECT id, branch_id, department_id, token_number, status,
                  assigned_doctor_id, preferred_doctor_id, reassignment_required
             FROM tokens
            WHERE id = ?
            LIMIT 1
            FOR UPDATE`,
          [tokenId]
        );
        const tokenRow = tokenRows[0];

        if (!REASSIGNABLE_TOKEN_STATUSES.has(tokenRow.status)) {
          throw new ConflictError(
            `Tokens in status "${tokenRow.status}" cannot be reassigned`
          );
        }

        if (
          tokenRow.assigned_doctor_id !== null &&
          Number(tokenRow.assigned_doctor_id) === Number(toDoctorId)
        ) {
          throw new ConflictError('Token is already assigned to the selected doctor');
        }

        const nextStatus = tokenRow.status === 'called' ? 'waiting' : tokenRow.status;

        // Preserve preferred_doctor_id untouched; update assigned_doctor_id and clear intervention flags
        await connection.execute(
          `UPDATE tokens
              SET assigned_doctor_id = ?,
                  assignment_source = 'manual',
                  reassignment_required = 0,
                  reassignment_reason = NULL,
                  status = ?,
                  called_at = ${tokenRow.status === 'called' ? 'NULL' : 'called_at'}
            WHERE id = ?`,
          [toDoctorId, nextStatus, tokenRow.id]
        );

        const [ledgerResult] = await connection.execute(
          `INSERT INTO token_reassignments (
             branch_id, token_id, department_id, from_doctor_id, to_doctor_id, reassigned_by, reason
           ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            tokenBranchId,
            tokenRow.id,
            tokenDeptId,
            tokenRow.assigned_doctor_id ?? null,
            toDoctorId,
            actor.id,
            reason,
          ]
        );

        await recordAuditLog(
          {
            branchId: tokenBranchId,
            actorUserId: actor.id,
            actorRole: actor.role,
            action: 'TOKEN_REASSIGNED',
            entityType: 'token',
            entityId: tokenRow.id,
            metadata: {
              tokenNumber: tokenRow.token_number,
              departmentId: tokenDeptId,
              fromDoctorId: tokenRow.assigned_doctor_id ?? null,
              toDoctorId,
              preferredDoctorId: tokenRow.preferred_doctor_id ?? null,
              previousStatus: tokenRow.status,
              nextStatus,
              reason,
            },
            ipAddress,
          },
          connection
        );

        return ledgerResult.insertId;
      });

      const updatedRow = await findTokenRowById(tokenId);
      const ledgerRows = await query(
        `SELECT tr.id, tr.branch_id, tr.token_id, tr.department_id,
                tr.from_doctor_id, tr.to_doctor_id, tr.reassigned_by, tr.reason, tr.created_at,
                from_su.full_name AS from_doctor_name,
                to_su.full_name AS to_doctor_name,
                actor_su.full_name AS reassigned_by_name
           FROM token_reassignments tr
           LEFT JOIN doctor_profiles from_dp ON from_dp.id = tr.from_doctor_id
           LEFT JOIN staff_users from_su ON from_su.id = from_dp.staff_user_id
           INNER JOIN doctor_profiles to_dp ON to_dp.id = tr.to_doctor_id
           INNER JOIN staff_users to_su ON to_su.id = to_dp.staff_user_id
           INNER JOIN staff_users actor_su ON actor_su.id = tr.reassigned_by
          WHERE tr.id = ?
          LIMIT 1`,
        [reassignmentId]
      );

      emitPublicQueueUpdate('queue:token_updated', {
        branchId: updatedRow.branch_id ?? actorBranchId,
        departmentId: updatedRow.department_id,
        token: updatedRow,
      });

      return {
        token: mapStaffToken(updatedRow),
        reassignment: mapTokenReassignment(ledgerRows[0]),
      };
    },

    async listTokenReassignments({ tokenId, actor }) {
      const actorBranchId = actor?.branchId ?? 1;
      const tokenRows = await query(
        `SELECT t.id, t.branch_id, t.department_id, t.assigned_doctor_id, d.assignment_mode
           FROM tokens t
           INNER JOIN departments d ON d.id = t.department_id
          WHERE t.id = ?
          LIMIT 1`,
        [tokenId]
      );
      if (tokenRows.length === 0) {
        throw new NotFoundError('Token not found');
      }

      const tokenRow = tokenRows[0];
      const tokenBranchId = tokenRow.branch_id ?? 1;
      assertStaffBranchAccess(actorBranchId, tokenBranchId);

      if (actor.role === 'doctor') {
        const doctorAccount = await resolveDoctorAccount(actor.id, actorBranchId);
        if (Number(doctorAccount.departmentId) !== Number(tokenRow.department_id)) {
          throw new ForbiddenError('Doctors can only view token history in their assigned department');
        }
        if (tokenRow.assignment_mode === 'multi_doctor') {
          const isCurrentDoctor =
            tokenRow.assigned_doctor_id !== null &&
            Number(tokenRow.assigned_doctor_id) === Number(doctorAccount.doctorProfileId);
          if (!isCurrentDoctor) {
            const historyCheck = await query(
              `SELECT id
                 FROM token_reassignments
                WHERE token_id = ? AND (from_doctor_id = ? OR to_doctor_id = ?)
                LIMIT 1`,
              [tokenId, doctorAccount.doctorProfileId, doctorAccount.doctorProfileId]
            );
            if (historyCheck.length === 0) {
              throw new ForbiddenError(
                'Doctors in a multi-doctor department can only view reassignment history for their own tokens'
              );
            }
          }
        }
      }

      const rows = await query(
        `SELECT tr.id, tr.branch_id, tr.token_id, tr.department_id,
                tr.from_doctor_id, tr.to_doctor_id, tr.reassigned_by, tr.reason, tr.created_at,
                from_su.full_name AS from_doctor_name,
                to_su.full_name AS to_doctor_name,
                actor_su.full_name AS reassigned_by_name
           FROM token_reassignments tr
           LEFT JOIN doctor_profiles from_dp ON from_dp.id = tr.from_doctor_id
           LEFT JOIN staff_users from_su ON from_su.id = from_dp.staff_user_id
           INNER JOIN doctor_profiles to_dp ON to_dp.id = tr.to_doctor_id
           INNER JOIN staff_users to_su ON to_su.id = to_dp.staff_user_id
           INNER JOIN staff_users actor_su ON actor_su.id = tr.reassigned_by
          WHERE tr.token_id = ? AND tr.branch_id = ?
          ORDER BY tr.created_at ASC, tr.id ASC`,
        [tokenId, tokenBranchId]
      );

      return rows.map(mapTokenReassignment);
    },

    async listStaffTokens({
      branchId: requestedBranchId,
      departmentId,
      assignedDoctorId,
      reassignmentRequired,
      status,
      date,
      actor,
    }) {
      const actorBranchId = actor?.branchId ?? 1;
      assertStaffBranchAccess(actorBranchId, requestedBranchId);

      let targetDate = date;
      if (!targetDate) {
        const branch = await branchService.getActiveBranchById(actorBranchId);
        targetDate = formatQueueDate(nowProvider(), branch.timezone);
      }

      const conditions = ['t.branch_id = ?', 't.queue_date = ?'];
      const params = [actorBranchId, targetDate];

      let scopedDeptId = departmentId ?? null;

      if (actor?.role === 'doctor') {
        const doctorAccount = await resolveDoctorAccount(actor.id, actorBranchId);
        if (scopedDeptId && Number(scopedDeptId) !== Number(doctorAccount.departmentId)) {
          throw new ForbiddenError('Doctors can only view tokens in their assigned department');
        }
        scopedDeptId = doctorAccount.departmentId;

        if (scopedDeptId) {
          conditions.push('t.department_id = ?');
          params.push(scopedDeptId);

          const deptRows = await query(
            'SELECT assignment_mode FROM departments WHERE id = ? LIMIT 1',
            [scopedDeptId]
          );
          const assignmentMode = deptRows[0]?.assignment_mode ?? 'single_doctor';

          if (assignmentMode === 'multi_doctor') {
            conditions.push('t.assigned_doctor_id = ?');
            params.push(doctorAccount.doctorProfileId);
          } else {
            conditions.push('(t.assigned_doctor_id = ? OR t.assigned_doctor_id IS NULL)');
            params.push(doctorAccount.doctorProfileId);
          }
        }
      } else {
        if (scopedDeptId) {
          conditions.push('t.department_id = ?');
          params.push(scopedDeptId);
        }
        if (assignedDoctorId !== undefined && assignedDoctorId !== null) {
          conditions.push('t.assigned_doctor_id = ?');
          params.push(assignedDoctorId);
        }
        if (reassignmentRequired !== undefined) {
          conditions.push('t.reassignment_required = ?');
          params.push(reassignmentRequired ? 1 : 0);
        }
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
