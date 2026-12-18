import { query as defaultQuery, withTransaction as defaultWithTransaction } from '../config/db.js';
import { getBranchDefaults } from '../config/env.js';
import { recordAuditLog as defaultRecordAuditLog } from './audit.service.js';
import { assertStaffBranchAccess } from './branch.service.js';
import {
  emitPublicQueueUpdate as defaultEmitPublicQueueUpdate,
  emitStaffBranchAlert as defaultEmitStaffBranchAlert,
} from '../socket/index.js';
import { formatQueueDate } from '../utils/timezone.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../utils/errors.js';

export const ALLOWED_AVAILABILITY_STATUSES = Object.freeze([
  'available',
  'busy',
  'on_break',
  'off_duty',
  'unavailable',
]);

export const ELIGIBLE_ASSIGNMENT_AVAILABILITY_STATUS = 'available';
export const ACTIVE_ATTENDING_AVAILABILITY_STATUSES = Object.freeze(new Set(['available', 'busy']));
export const INELIGIBLE_ASSIGNMENT_AVAILABILITY_STATUSES = Object.freeze([
  'busy',
  'on_break',
  'off_duty',
  'unavailable',
]);
export const UNAVAILABLE_FLAG_STATUSES = Object.freeze(new Set(['unavailable', 'off_duty']));

/**
 * Operational availability for new automatic assignments (zero clinical triage):
 * Strictly active doctor/staff account with availability_status === 'available'.
 * Walk-in acceptance (is_accepting_walk_ins) is tracked separately so disabling
 * walk-ins does not alter operational availability for other booking types.
 */
export function isDoctorAvailableForAutoAssignment(doctor) {
  if (!doctor) {
    return false;
  }
  const isActive = doctor.isActive !== undefined ? Boolean(doctor.isActive) : Boolean(doctor.is_active);
  const staffIsActive =
    doctor.staffIsActive !== undefined
      ? Boolean(doctor.staffIsActive)
      : doctor.staff_is_active !== undefined
        ? Boolean(doctor.staff_is_active)
        : isActive;
  const availabilityStatus = doctor.availabilityStatus ?? doctor.availability_status;

  return (
    isActive &&
    staffIsActive &&
    availabilityStatus === ELIGIBLE_ASSIGNMENT_AVAILABILITY_STATUS
  );
}

/**
 * Walk-in-specific automatic assignment eligibility:
 * Requires general operational availability plus is_accepting_walk_ins === true.
 */
export function isDoctorEligibleForWalkInAutoAssignment(doctor) {
  if (!isDoctorAvailableForAutoAssignment(doctor)) {
    return false;
  }
  const isAcceptingWalkIns =
    doctor.isAcceptingWalkIns !== undefined
      ? Boolean(doctor.isAcceptingWalkIns)
      : Boolean(doctor.is_accepting_walk_ins);

  return isAcceptingWalkIns;
}

/**
 * Single-doctor department attending constraint (executed inside an active transaction):
 * Ensures a single_doctor department has at most one active attending doctor
 * (availability_status IN ('available', 'busy'), dp.is_active = 1, su.is_active = 1).
 * Note: 'busy' doctors cannot receive new automatic assignments, yet still occupy
 * the department's single attending slot until stepping to on_break/off_duty/unavailable.
 */
export async function assertSingleDoctorAttendingConstraintInTx(
  connection,
  { branchId, departmentId, excludeDoctorProfileId = null, departmentRow = null }
) {
  if (!departmentId) {
    throw new ConflictError('Doctor must belong to an active department');
  }

  let dept = departmentRow;
  if (!dept) {
    const [deptRows] = await connection.execute(
      'SELECT id, branch_id, is_active, assignment_mode FROM departments WHERE id = ? LIMIT 1 FOR UPDATE',
      [departmentId]
    );
    dept = deptRows[0] ?? null;
  }

  if (!dept || !dept.is_active) {
    throw new ConflictError('Doctor must belong to an active department');
  }

  if (dept.assignment_mode !== 'single_doctor') {
    return;
  }

  const [attendingDocs] = await connection.execute(
    `SELECT dp.id
       FROM doctor_profiles dp
       INNER JOIN staff_users su ON su.id = dp.staff_user_id
      WHERE dp.branch_id = ?
        AND dp.department_id = ?
        AND (? IS NULL OR dp.id != ?)
        AND dp.is_active = 1
        AND su.is_active = 1
        AND dp.availability_status IN ('available', 'busy')
      LIMIT 1
      FOR UPDATE`,
    [branchId, departmentId, excludeDoctorProfileId, excludeDoctorProfileId]
  );

  if (attendingDocs.length > 0) {
    throw new ConflictError(
      'Single-doctor department already has an active attending doctor (available or busy); switch department to multi_doctor first'
    );
  }
}

const DOCTOR_SELECT = `
  SELECT dp.id, dp.staff_user_id, dp.branch_id, dp.department_id,
         dp.specialization, dp.qualification, dp.room_number,
         dp.availability_status, dp.availability_reason, dp.availability_updated_at,
         dp.is_accepting_walk_ins, dp.is_active, dp.created_at, dp.updated_at,
         su.full_name, su.email, su.is_active AS staff_is_active,
         d.code AS department_code, d.name AS department_name, d.assignment_mode
    FROM doctor_profiles dp
    INNER JOIN staff_users su ON su.id = dp.staff_user_id
    LEFT JOIN departments d ON d.id = dp.department_id
`;

export function mapDoctorProfile(row) {
  if (!row) {
    return null;
  }

  return {
    id: row.id,
    staffUserId: row.staff_user_id,
    branchId: row.branch_id ?? 1,
    departmentId: row.department_id ?? null,
    departmentCode: row.department_code ?? null,
    departmentName: row.department_name ?? null,
    assignmentMode: row.assignment_mode ?? 'single_doctor',
    fullName: row.full_name,
    email: row.email,
    specialization: row.specialization ?? null,
    qualification: row.qualification ?? null,
    roomNumber: row.room_number ?? null,
    availabilityStatus: row.availability_status,
    availabilityReason: row.availability_reason ?? null,
    availabilityUpdatedAt: row.availability_updated_at ?? null,
    isAcceptingWalkIns: Boolean(row.is_accepting_walk_ins),
    isAvailableForAutoAssignment: isDoctorAvailableForAutoAssignment(row),
    isEligibleForWalkInAssignment: isDoctorEligibleForWalkInAutoAssignment(row),
    isActive: Boolean(row.is_active),
    staffIsActive: row.staff_is_active === undefined ? Boolean(row.is_active) : Boolean(row.staff_is_active),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Flags active pre-consultation tokens owned by an unavailable/deactivated doctor for receptionist
 * intervention without ever altering assigned_doctor_id or status silently.
 */
export async function flagAssignedTokensReassignmentInTx(
  connection,
  { doctorProfileId, branchId, queueDate, reason }
) {
  const [affectedRows] = await connection.execute(
    `SELECT id
       FROM tokens
      WHERE branch_id = ?
        AND queue_date = ?
        AND assigned_doctor_id = ?
        AND status IN ('waiting', 'called', 'skipped')
        AND reassignment_required = 0
      ORDER BY id ASC
      FOR UPDATE`,
    [branchId, queueDate, doctorProfileId]
  );

  if (affectedRows.length === 0) {
    return [];
  }

  const flaggedIds = affectedRows.map((row) => row.id);
  const placeholders = flaggedIds.map(() => '?').join(', ');

  await connection.execute(
    `UPDATE tokens
        SET reassignment_required = 1,
            reassignment_reason = ?
      WHERE id IN (${placeholders})`,
    [reason, ...flaggedIds]
  );

  return flaggedIds;
}

/**
 * Post-commit emitter for unavailability / deactivation flagging:
 * Sends sanitized public token updates (reassignmentRequired only, zero PII)
 * and alerts authenticated /staff branch sockets.
 */
export async function notifyReassignmentRequiredPostCommit({
  query,
  flaggedTokenIds,
  branchId,
  departmentId = null,
  doctorProfileId,
  emitPublicQueueUpdate = defaultEmitPublicQueueUpdate,
  emitStaffBranchAlert = defaultEmitStaffBranchAlert,
}) {
  if (!Array.isArray(flaggedTokenIds) || flaggedTokenIds.length === 0) {
    return;
  }

  const placeholders = flaggedTokenIds.map(() => '?').join(', ');
  const rows = await query(
    `SELECT t.id, t.branch_id, t.department_id, t.token_number, t.sequence_number,
            t.priority, t.status, t.assigned_doctor_id, t.reassignment_required,
            t.called_at, t.started_at, t.completed_at, t.created_at,
            d.code AS department_code, d.name AS department_name,
            doc.full_name AS assigned_doctor_name
       FROM tokens t
       INNER JOIN departments d ON d.id = t.department_id
       LEFT JOIN doctor_profiles dp ON dp.id = t.assigned_doctor_id
       LEFT JOIN staff_users doc ON doc.id = dp.staff_user_id
      WHERE t.id IN (${placeholders})
      ORDER BY t.id ASC`,
    flaggedTokenIds
  );

  for (const row of rows) {
    if (row && row.id && row.token_number) {
      emitPublicQueueUpdate('queue:token_updated', {
        branchId: row.branch_id ?? branchId,
        departmentId: row.department_id ?? departmentId,
        token: row,
      });
    }
  }

  emitStaffBranchAlert('staff:reassignment_required', {
    branchId,
    departmentId,
    doctorProfileId,
    flaggedTokensCount: flaggedTokenIds.length,
  });
}

export async function resolveDoctorAccountWithExecutor(executor, { staffUserId, branchId }) {
  const rows = await executor(
    `SELECT dp.id AS doctor_profile_id,
            dp.staff_user_id,
            dp.branch_id,
            dp.department_id,
            dp.availability_status,
            dp.is_accepting_walk_ins,
            dp.is_active,
            su.role,
            su.is_active AS staff_is_active,
            su.full_name,
            b.is_active AS branch_is_active
       FROM doctor_profiles dp
       INNER JOIN staff_users su ON su.id = dp.staff_user_id
       INNER JOIN branches b ON b.id = dp.branch_id
      WHERE dp.staff_user_id = ?
        AND dp.branch_id = ?
      LIMIT 1`,
    [staffUserId, branchId]
  );

  const row = rows[0];
  if (
    !row ||
    row.role !== 'doctor' ||
    !row.staff_is_active ||
    !row.is_active ||
    row.branch_is_active === 0
  ) {
    throw new ForbiddenError('Active doctor profile not found for this branch');
  }

  return {
    doctorProfileId: row.doctor_profile_id,
    staffUserId: row.staff_user_id,
    branchId: row.branch_id,
    departmentId: row.department_id ?? null,
    availabilityStatus: row.availability_status,
    isAcceptingWalkIns: Boolean(row.is_accepting_walk_ins),
    fullName: row.full_name,
  };
}

export function createDoctorService({
  query = defaultQuery,
  withTransaction = defaultWithTransaction,
  recordAuditLog = defaultRecordAuditLog,
  emitPublicQueueUpdate = defaultEmitPublicQueueUpdate,
  emitStaffBranchAlert = defaultEmitStaffBranchAlert,
  nowProvider = () => new Date(),
  defaultTimeZoneProvider = () => getBranchDefaults().defaultTimeZone,
} = {}) {
  async function findByDoctorProfileId(doctorProfileId) {
    const rows = await query(`${DOCTOR_SELECT} WHERE dp.id = ? LIMIT 1`, [doctorProfileId]);
    return rows[0] ?? null;
  }

  async function resolveDoctorAccount(staffUserId, branchId = 1, connection = null) {
    const executor = connection
      ? async (sql, params) => {
          const [rows] = await connection.execute(sql, params);
          return rows;
        }
      : query;

    return resolveDoctorAccountWithExecutor(executor, { staffUserId, branchId });
  }

  return {
    resolveDoctorAccount,

    async listDoctors({
      branchId: requestedBranchId,
      departmentId,
      availabilityStatus,
      includeInactive = false,
      actor,
    }) {
      const actorBranchId = actor?.branchId ?? 1;
      assertStaffBranchAccess(actorBranchId, requestedBranchId);

      const conditions = ['dp.branch_id = ?'];
      const params = [actorBranchId];

      if (!(includeInactive && actor?.role === 'admin')) {
        conditions.push('dp.is_active = 1', 'su.is_active = 1');
      }

      if (departmentId !== undefined && departmentId !== null) {
        conditions.push('dp.department_id = ?');
        params.push(departmentId);
      }

      if (availabilityStatus) {
        conditions.push('dp.availability_status = ?');
        params.push(availabilityStatus);
      }

      const rows = await query(
        `${DOCTOR_SELECT}
          WHERE ${conditions.join(' AND ')}
          ORDER BY su.full_name ASC, dp.id ASC`,
        params
      );

      return rows.map(mapDoctorProfile);
    },

    async listAvailableDoctorsForAssignment({
      branchId: requestedBranchId,
      departmentId,
      walkInOnly = false,
      actor,
    }) {
      const actorBranchId = actor?.branchId ?? 1;
      assertStaffBranchAccess(actorBranchId, requestedBranchId);

      const conditions = [
        'dp.branch_id = ?',
        'dp.is_active = 1',
        'su.is_active = 1',
        "dp.availability_status = 'available'",
      ];
      if (walkInOnly) {
        conditions.push('dp.is_accepting_walk_ins = 1');
      }
      const params = [actorBranchId];

      if (departmentId !== undefined && departmentId !== null) {
        conditions.push('dp.department_id = ?');
        params.push(departmentId);
      }

      const rows = await query(
        `${DOCTOR_SELECT}
          WHERE ${conditions.join(' AND ')}
          ORDER BY su.full_name ASC, dp.id ASC`,
        params
      );

      return rows.map(mapDoctorProfile);
    },

    async getDoctorById({ doctorProfileId, actor }) {
      const actorBranchId = actor?.branchId ?? 1;
      const row = await findByDoctorProfileId(doctorProfileId);
      if (!row) {
        throw new NotFoundError('Doctor profile not found');
      }

      assertStaffBranchAccess(actorBranchId, row.branch_id ?? 1);
      return mapDoctorProfile(row);
    },

    async updateDoctorProfile({
      doctorProfileId,
      departmentId,
      specialization,
      qualification,
      roomNumber,
      isAcceptingWalkIns,
      isActive,
      actor,
      ipAddress = null,
    }) {
      const actorBranchId = actor?.branchId ?? 1;
      const now = nowProvider();

      const txMeta = await withTransaction(async (connection) => {
        // Canonical lock order: branches -> departments -> staff_users -> doctor_profiles -> tokens
        const [branchRows] = await connection.execute(
          'SELECT id, timezone, is_active FROM branches WHERE id = ? LIMIT 1',
          [actorBranchId]
        );
        if (branchRows.length === 0 || !branchRows[0].is_active) {
          throw new ConflictError('Hospital branch is inactive');
        }
        const timeZone = branchRows[0].timezone || defaultTimeZoneProvider();

        const [docLookup] = await connection.execute(
          'SELECT id, staff_user_id, branch_id, department_id FROM doctor_profiles WHERE id = ? LIMIT 1',
          [doctorProfileId]
        );
        if (docLookup.length === 0) {
          throw new NotFoundError('Doctor profile not found');
        }
        const docBranchId = docLookup[0].branch_id ?? 1;
        assertStaffBranchAccess(actorBranchId, docBranchId);

        const deptToLock = departmentId !== undefined ? departmentId : docLookup[0].department_id;
        let lockedDeptRow = null;
        if (deptToLock) {
          const [deptRows] = await connection.execute(
            'SELECT id, branch_id, is_active, assignment_mode FROM departments WHERE id = ? LIMIT 1 FOR UPDATE',
            [deptToLock]
          );
          if (deptRows.length === 0) {
            throw new NotFoundError('Target department not found');
          }
          assertStaffBranchAccess(actorBranchId, deptRows[0].branch_id ?? 1);
          if (departmentId !== undefined && !deptRows[0].is_active) {
            throw new ConflictError('Cannot assign a doctor to an inactive department');
          }
          lockedDeptRow = deptRows[0];
        }

        const [staffRows] = await connection.execute(
          'SELECT id, branch_id, role, is_active FROM staff_users WHERE id = ? LIMIT 1 FOR UPDATE',
          [docLookup[0].staff_user_id]
        );
        if (staffRows.length === 0 || staffRows[0].role !== 'doctor') {
          throw new ConflictError('Linked staff account is missing or no longer has doctor role');
        }

        const [profileRows] = await connection.execute(
          `SELECT id, staff_user_id, branch_id, department_id, specialization, qualification,
                  room_number, availability_status, availability_reason,
                  is_accepting_walk_ins, is_active
             FROM doctor_profiles
            WHERE id = ?
            LIMIT 1
            FOR UPDATE`,
          [doctorProfileId]
        );
        const current = profileRows[0];

        const nextDepartmentId = departmentId !== undefined ? departmentId : current.department_id;
        if (
          departmentId !== undefined &&
          current.department_id !== null &&
          Number(departmentId) !== Number(current.department_id)
        ) {
          const [openTokens] = await connection.execute(
            `SELECT id
               FROM tokens
              WHERE assigned_doctor_id = ?
                AND status IN ('waiting', 'called', 'in_consultation', 'skipped')
              LIMIT 1
              FOR UPDATE`,
            [doctorProfileId]
          );
          if (openTokens.length > 0) {
            throw new ConflictError(
              'Cannot change department while tokens are actively assigned to this doctor; resolve or reassign active tokens first'
            );
          }

          // Preserve historical fk_tokens_assigned_doc_dept_branch integrity on completed/cancelled rows
          const [historicalTokens] = await connection.execute(
            'SELECT id FROM tokens WHERE assigned_doctor_id = ? LIMIT 1',
            [doctorProfileId]
          );
          if (historicalTokens.length > 0) {
            throw new ConflictError(
              'Cannot reassign department on a doctor profile with existing historical tokens; create a new department profile instead'
            );
          }
        }

        const nextSpecialization =
          specialization !== undefined ? specialization : current.specialization;
        const nextQualification = qualification !== undefined ? qualification : current.qualification;
        const nextRoomNumber = roomNumber !== undefined ? roomNumber : current.room_number;
        const nextAcceptingWalkIns =
          isAcceptingWalkIns !== undefined
            ? isAcceptingWalkIns
              ? 1
              : 0
            : current.is_accepting_walk_ins;
        const nextActive = isActive !== undefined ? (isActive ? 1 : 0) : current.is_active;

        let nextAvailability = current.availability_status;
        let nextReason = current.availability_reason;
        let updateAvailabilityTime = false;

        if (isActive === false && current.is_active) {
          nextAvailability = 'unavailable';
          nextReason = 'Doctor profile deactivated';
          updateAvailabilityTime = true;
        } else if (
          nextActive &&
          ACTIVE_ATTENDING_AVAILABILITY_STATUSES.has(nextAvailability) &&
          (!current.is_active ||
            (departmentId !== undefined && Number(departmentId) !== Number(current.department_id)))
        ) {
          await assertSingleDoctorAttendingConstraintInTx(connection, {
            branchId: docBranchId,
            departmentId: nextDepartmentId,
            excludeDoctorProfileId: doctorProfileId,
            departmentRow: lockedDeptRow,
          });
        }

        if (isActive !== undefined) {
          await connection.execute(
            `UPDATE staff_users
                SET department_id = ?,
                    is_active = ?,
                    token_version = token_version + 1
              WHERE id = ?`,
            [nextDepartmentId, nextActive, current.staff_user_id]
          );
        } else if (departmentId !== undefined) {
          await connection.execute('UPDATE staff_users SET department_id = ? WHERE id = ?', [
            nextDepartmentId,
            current.staff_user_id,
          ]);
        }

        await connection.execute(
          `UPDATE doctor_profiles
              SET department_id = ?,
                  specialization = ?,
                  qualification = ?,
                  room_number = ?,
                  availability_status = ?,
                  availability_reason = ?,
                  availability_updated_at = ${
                    updateAvailabilityTime ? 'CURRENT_TIMESTAMP' : 'availability_updated_at'
                  },
                  is_accepting_walk_ins = ?,
                  is_active = ?
            WHERE id = ?`,
          [
            nextDepartmentId,
            nextSpecialization,
            nextQualification,
            nextRoomNumber,
            nextAvailability,
            nextReason,
            nextAcceptingWalkIns,
            nextActive,
            doctorProfileId,
          ]
        );

        let flaggedTokenIds = [];
        if (isActive === false) {
          const queueDate = formatQueueDate(now, timeZone);
          flaggedTokenIds = await flagAssignedTokensReassignmentInTx(connection, {
            doctorProfileId,
            branchId: docBranchId,
            queueDate,
            reason: 'Doctor profile deactivated',
          });
        }

        await recordAuditLog(
          {
            branchId: actorBranchId,
            actorUserId: actor.id,
            actorRole: actor.role,
            action: 'DOCTOR_PROFILE_UPDATED',
            entityType: 'doctor_profile',
            entityId: doctorProfileId,
            metadata: {
              departmentId: nextDepartmentId,
              isActive: Boolean(nextActive),
              roomNumber: nextRoomNumber,
              flaggedTokensCount: flaggedTokenIds.length,
            },
            ipAddress,
          },
          connection
        );

        return {
          flaggedTokenIds,
          branchId: docBranchId,
          departmentId: nextDepartmentId,
        };
      });

      await notifyReassignmentRequiredPostCommit({
        query,
        flaggedTokenIds: txMeta.flaggedTokenIds,
        branchId: txMeta.branchId,
        departmentId: txMeta.departmentId,
        doctorProfileId,
        emitPublicQueueUpdate,
        emitStaffBranchAlert,
      });

      return mapDoctorProfile(await findByDoctorProfileId(doctorProfileId));
    },

    async updateDoctorAvailability({
      targetDoctorProfileId = null,
      availabilityStatus,
      reason = null,
      isAcceptingWalkIns,
      actor,
      ipAddress = null,
    }) {
      const actorBranchId = actor?.branchId ?? 1;
      const now = nowProvider();

      let resolvedDoctorId = targetDoctorProfileId;
      if (actor.role === 'doctor') {
        const selfAccount = await resolveDoctorAccount(actor.id, actorBranchId);
        if (
          targetDoctorProfileId !== null &&
          targetDoctorProfileId !== undefined &&
          Number(targetDoctorProfileId) !== Number(selfAccount.doctorProfileId)
        ) {
          throw new ForbiddenError('Doctors can only update their own availability');
        }
        resolvedDoctorId = selfAccount.doctorProfileId;
      }

      if (!resolvedDoctorId) {
        throw new NotFoundError('Doctor profile not found');
      }

      const txResult = await withTransaction(async (connection) => {
        // Canonical lock order: branches -> departments -> staff_users -> doctor_profiles -> tokens
        const [branchRows] = await connection.execute(
          'SELECT id, timezone, is_active FROM branches WHERE id = ? LIMIT 1',
          [actorBranchId]
        );
        if (branchRows.length === 0 || !branchRows[0].is_active) {
          throw new ConflictError('Hospital branch is inactive');
        }
        const timeZone = branchRows[0].timezone || defaultTimeZoneProvider();

        const [docMetaRows] = await connection.execute(
          'SELECT id, staff_user_id, branch_id, department_id FROM doctor_profiles WHERE id = ? LIMIT 1',
          [resolvedDoctorId]
        );
        if (docMetaRows.length === 0) {
          throw new NotFoundError('Doctor profile not found');
        }
        const docBranchId = docMetaRows[0].branch_id ?? 1;
        assertStaffBranchAccess(actorBranchId, docBranchId);

        let deptRow = null;
        if (docMetaRows[0].department_id) {
          const [deptRows] = await connection.execute(
            'SELECT id, branch_id, is_active, assignment_mode FROM departments WHERE id = ? LIMIT 1 FOR UPDATE',
            [docMetaRows[0].department_id]
          );
          deptRow = deptRows[0] ?? null;
        }

        const [staffRows] = await connection.execute(
          'SELECT id, role, is_active FROM staff_users WHERE id = ? LIMIT 1 FOR UPDATE',
          [docMetaRows[0].staff_user_id]
        );
        const [profileRows] = await connection.execute(
          `SELECT id, staff_user_id, branch_id, department_id,
                  availability_status, availability_reason, is_accepting_walk_ins, is_active
             FROM doctor_profiles
            WHERE id = ?
            LIMIT 1
            FOR UPDATE`,
          [resolvedDoctorId]
        );
        const current = profileRows[0];

        if (!current.is_active || staffRows.length === 0 || !staffRows[0].is_active) {
          throw new ConflictError('Cannot update availability for an inactive doctor profile');
        }

        if (ACTIVE_ATTENDING_AVAILABILITY_STATUSES.has(availabilityStatus)) {
          await assertSingleDoctorAttendingConstraintInTx(connection, {
            branchId: docBranchId,
            departmentId: deptRow?.id ?? null,
            excludeDoctorProfileId: resolvedDoctorId,
            departmentRow: deptRow,
          });
        }

        const nextAcceptingWalkIns =
          isAcceptingWalkIns !== undefined
            ? isAcceptingWalkIns
              ? 1
              : 0
            : current.is_accepting_walk_ins;
        const normalizedReason =
          reason !== undefined ? reason : UNAVAILABLE_FLAG_STATUSES.has(availabilityStatus) ? current.availability_reason : null;

        await connection.execute(
          `UPDATE doctor_profiles
              SET availability_status = ?,
                  availability_reason = ?,
                  availability_updated_at = CURRENT_TIMESTAMP,
                  is_accepting_walk_ins = ?
            WHERE id = ?`,
          [availabilityStatus, normalizedReason, nextAcceptingWalkIns, resolvedDoctorId]
        );

        let flaggedTokenIds = [];
        if (UNAVAILABLE_FLAG_STATUSES.has(availabilityStatus)) {
          const queueDate = formatQueueDate(now, timeZone);
          flaggedTokenIds = await flagAssignedTokensReassignmentInTx(connection, {
            doctorProfileId: resolvedDoctorId,
            branchId: docBranchId,
            queueDate,
            reason: normalizedReason || `Doctor marked ${availabilityStatus}`,
          });
        }

        await recordAuditLog(
          {
            branchId: actorBranchId,
            actorUserId: actor.id,
            actorRole: actor.role,
            action: 'DOCTOR_AVAILABILITY_UPDATED',
            entityType: 'doctor_profile',
            entityId: resolvedDoctorId,
            metadata: {
              previousStatus: current.availability_status,
              nextStatus: availabilityStatus,
              isAcceptingWalkIns: Boolean(nextAcceptingWalkIns),
              flaggedTokensCount: flaggedTokenIds.length,
              reason: normalizedReason ?? null,
            },
            ipAddress,
          },
          connection
        );

        return {
          flaggedTokenIds,
          branchId: docBranchId,
          departmentId: deptRow?.id ?? current.department_id ?? null,
        };
      });

      await notifyReassignmentRequiredPostCommit({
        query,
        flaggedTokenIds: txResult.flaggedTokenIds,
        branchId: txResult.branchId,
        departmentId: txResult.departmentId,
        doctorProfileId: resolvedDoctorId,
        emitPublicQueueUpdate,
        emitStaffBranchAlert,
      });

      return {
        doctor: mapDoctorProfile(await findByDoctorProfileId(resolvedDoctorId)),
        flaggedTokensCount: txResult.flaggedTokenIds.length,
      };
    },
  };
}

export const doctorService = createDoctorService();
