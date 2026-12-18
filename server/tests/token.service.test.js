import test from 'node:test';
import assert from 'node:assert/strict';
import { createTokenService } from '../src/services/token.service.js';
import { sanitizePublicQueuePayload } from '../src/socket/sanitizer.js';
import { ConflictError, ForbiddenError, ValidationError } from '../src/utils/errors.js';

test('issueToken increments queue_counters inside transaction, writes PII-free audit, and emits sanitized event', async () => {
  const txCalls = [];
  const auditEvents = [];
  const emitted = [];

  const service = createTokenService({
    query: async () => [
      {
        id: 101,
        department_id: 1,
        department_code: 'GEN',
        department_name: 'General Medicine',
        queue_date: '2026-12-08',
        sequence_number: 5,
        token_number: 'GEN-005',
        patient_name: 'Ravi Kumar',
        patient_phone: '+919876543210',
        priority: 'priority',
        status: 'waiting',
        notes: 'Fever check',
        created_by: 2,
        created_at: '2026-12-08T10:00:00.000Z',
        updated_at: '2026-12-08T10:00:00.000Z',
      },
    ],
    withTransaction: async (fn) => {
      const connection = {
        execute: async (sql, params) => {
          txCalls.push({ sql, params });
          if (sql.includes('FROM departments')) {
            return [[{ id: 1, code: 'GEN', name: 'General Medicine', is_active: 1 }]];
          }
          if (sql.includes('FROM queue_counters')) {
            return [[{ last_seq: 4 }]];
          }
          if (sql.includes('INSERT INTO tokens')) {
            return [{ insertId: 101 }];
          }
          return [{}];
        },
      };
      return fn(connection);
    },
    recordAuditLog: async (event) => {
      auditEvents.push(event);
      return 1;
    },
    emitPublicQueueUpdate: (eventName, payload) => {
      emitted.push({ eventName, safe: sanitizePublicQueuePayload({ ...payload, eventType: eventName }) });
    },
    nowProvider: () => new Date('2026-12-08T10:00:00.000Z'),
  });

  const token = await service.issueToken({
    departmentId: 1,
    patientName: 'Ravi Kumar',
    patientPhone: '+919876543210',
    priority: 'priority',
    notes: 'Fever check',
    actor: { id: 2, role: 'receptionist' },
  });

  assert.equal(token.tokenNumber, 'GEN-005');
  assert.equal(token.sequenceNumber, 5);
  assert.ok(txCalls.some((c) => c.sql.includes('queue_counters') && c.sql.includes('FOR UPDATE')));
  assert.equal(auditEvents[0].action, 'TOKEN_ISSUED');
  assert.equal('patientPhone' in auditEvents[0].metadata, false);
  assert.equal(emitted[0].eventName, 'queue:token_issued');
  assert.equal('patient_phone' in emitted[0].safe.token, false);
  assert.equal('patient_name' in emitted[0].safe.token, false);
  assert.equal('notes' in emitted[0].safe.token, false);
});

test('issueToken rejects inactive departments', async () => {
  const service = createTokenService({
    withTransaction: async (fn) =>
      fn({
        execute: async () => [[{ id: 3, code: 'PED', name: 'Pediatrics', is_active: 0 }]],
      }),
  });

  await assert.rejects(
    () =>
      service.issueToken({
        departmentId: 3,
        patientName: 'Test Patient',
        patientPhone: '9876543210',
        actor: { id: 1, role: 'admin' },
      }),
    ConflictError
  );
});

test('updateTokenStatus enforces state machine and doctor RBAC department boundaries', async () => {
  const service = createTokenService({
    withTransaction: async (fn) =>
      fn({
        execute: async () => [
          [
            {
              id: 55,
              department_id: 2,
              token_number: 'CARD-001',
              status: 'completed',
              assigned_doctor_id: 9,
              notes: null,
            },
          ],
        ],
      }),
  });

  await assert.rejects(
    () =>
      service.updateTokenStatus({
        tokenId: 55,
        status: 'waiting',
        actor: { id: 1, role: 'admin' },
      }),
    ConflictError
  );

  await assert.rejects(
    () =>
      service.updateTokenStatus({
        tokenId: 55,
        status: 'in_consultation',
        actor: { id: 7, role: 'doctor', departmentId: 1 },
      }),
    ForbiddenError
  );
});

test('updateTokenStatus forbids doctors from cancelling tokens', async () => {
  const service = createTokenService({
    withTransaction: async (fn) =>
      fn({
        execute: async () => [
          [
            {
              id: 56,
              department_id: 1,
              token_number: 'GEN-002',
              status: 'waiting',
              assigned_doctor_id: null,
              notes: null,
            },
          ],
        ],
      }),
  });

  await assert.rejects(
    () =>
      service.updateTokenStatus({
        tokenId: 56,
        status: 'cancelled',
        actor: { id: 7, role: 'doctor', departmentId: 1 },
      }),
    ForbiddenError
  );
});

test('listPublicQueues and trackPublicToken strip patient PII', async () => {
  const sampleRow = {
    id: 11,
    department_id: 1,
    department_code: 'GEN',
    department_name: 'General Medicine',
    token_number: 'GEN-003',
    sequence_number: 3,
    patient_name: 'Private Name',
    patient_phone: '9998887776',
    priority: 'normal',
    status: 'waiting',
    notes: 'Private clinical note',
    assigned_doctor_id: null,
    assigned_doctor_name: null,
    created_at: '2026-12-08T10:00:00.000Z',
  };

  const service = createTokenService({
    query: async (sql) => {
      if (sql.includes('FROM branches')) {
        return [{ id: 1, code: 'MAIN', name: 'Main Hospital', timezone: 'UTC', is_active: 1 }];
      }
      if (sql.includes('COUNT(*)')) {
        return [{ ahead_count: 2 }];
      }
      return [sampleRow];
    },
    nowProvider: () => new Date('2026-12-08T10:00:00.000Z'),
  });

  const publicList = await service.listPublicQueues();
  assert.equal(publicList.tokens.length, 1);
  assert.equal('patient_phone' in publicList.tokens[0], false);
  assert.equal('patient_name' in publicList.tokens[0], false);

  const tracked = await service.trackPublicToken({ tokenNumber: 'GEN-003' });
  assert.equal(tracked.aheadCount, 2);
  assert.equal('patient_phone' in tracked.token, false);
  assert.equal('notes' in tracked.token, false);
});

test('updateTokenStatus resolves canonical doctor_profiles.id rather than actor.id when claiming unassigned token', async () => {
  const updates = [];
  const service = createTokenService({
    query: async () => [
      {
        id: 77,
        branch_id: 1,
        department_id: 1,
        department_code: 'GEN',
        department_name: 'General Medicine',
        queue_date: '2026-12-16',
        sequence_number: 1,
        token_number: 'GEN-001',
        patient_name: 'Patient A',
        patient_phone: '9876543210',
        priority: 'normal',
        status: 'called',
        assigned_doctor_id: 42,
        assigned_doctor_name: 'Dr. Rao',
        reassignment_required: 0,
        reassignment_reason: null,
        created_at: '2026-12-16T10:00:00.000Z',
        updated_at: '2026-12-16T10:00:00.000Z',
      },
    ],
    withTransaction: async (fn) =>
      fn({
        execute: async (sql, params) => {
          updates.push({ sql, params });
          if (sql.includes('FROM departments')) {
            return [[{ id: 1, branch_id: 1, assignment_mode: 'single_doctor', is_active: 1, branch_is_active: 1 }]];
          }
          if (sql.includes('FROM tokens')) {
            return [
              [
                {
                  id: 77,
                  branch_id: 1,
                  department_id: 1,
                  token_number: 'GEN-001',
                  status: 'waiting',
                  assigned_doctor_id: null,
                  reassignment_required: 0,
                  notes: null,
                },
              ],
            ];
          }
          return [{}];
        },
      }),
    resolveDoctorAccount: async (staffUserId, branchId) => {
      assert.equal(staffUserId, 7);
      assert.equal(branchId, 1);
      return { doctorProfileId: 42, staffUserId: 7, branchId: 1, departmentId: 1 };
    },
    recordAuditLog: async () => 1,
    emitPublicQueueUpdate: () => {},
  });

  const updated = await service.updateTokenStatus({
    tokenId: 77,
    status: 'called',
    actor: { id: 7, branchId: 1, role: 'doctor', departmentId: 1 },
  });

  const updateCall = updates.find((u) => u.sql.includes('UPDATE tokens'));
  assert.equal(updateCall.params[1], 42);
  assert.notEqual(updateCall.params[1], 7);
  assert.equal(updated.assignedDoctorId, 42);
});

test('issueToken enforces preferred/manual walk-in policy, allows busy explicit assignment, and preserves preferred_doctor_id on override', async () => {
  const doctorMap = {
    10: { id: 10, staff_user_id: 100, branch_id: 1, department_id: 2, availability_status: 'busy', is_accepting_walk_ins: 1, is_active: 1, role: 'doctor', staff_is_active: 1 },
    11: { id: 11, staff_user_id: 101, branch_id: 1, department_id: 2, availability_status: 'available', is_accepting_walk_ins: 0, is_active: 1, role: 'doctor', staff_is_active: 1 },
    12: { id: 12, staff_user_id: 102, branch_id: 1, department_id: 2, availability_status: 'unavailable', is_accepting_walk_ins: 1, is_active: 1, role: 'doctor', staff_is_active: 1 },
  };
  let lastInsertParams = null;

  const service = createTokenService({
    query: async () => [
      {
        id: 201,
        branch_id: 1,
        department_id: 2,
        department_code: 'CARD',
        department_name: 'Cardiology',
        queue_date: '2026-12-18',
        sequence_number: 1,
        token_number: 'CARD-001',
        patient_name: 'Asha',
        patient_phone: '9876543210',
        priority: 'normal',
        status: 'waiting',
        assigned_doctor_id: lastInsertParams?.[8] ?? 10,
        preferred_doctor_id: lastInsertParams?.[9] ?? 12,
        assignment_source: lastInsertParams?.[10] ?? 'manual',
        reassignment_required: 0,
        reassignment_reason: null,
        created_at: '2026-12-18T10:00:00.000Z',
        updated_at: '2026-12-18T10:00:00.000Z',
      },
    ],
    withTransaction: async (fn) =>
      fn({
        execute: async (sql, params = []) => {
          if (sql.includes('FROM departments')) {
            return [[{ id: 2, branch_id: 1, code: 'CARD', name: 'Cardiology', assignment_mode: 'multi_doctor', is_active: 1, branch_is_active: 1, branch_timezone: 'Asia/Kolkata' }]];
          }
          if (sql.includes('FROM doctor_profiles dp')) {
            const doc = doctorMap[Number(params[0])];
            return [doc ? [doc] : []];
          }
          if (sql.includes('FROM queue_counters')) {
            return [[{ last_seq: 0 }]];
          }
          if (sql.includes('INSERT INTO tokens')) {
            lastInsertParams = params;
            return [{ insertId: 201 }];
          }
          return [{}];
        },
      }),
    recordAuditLog: async () => 1,
    emitPublicQueueUpdate: () => {},
  });

  // Preferred doctor who is not accepting walk-ins is rejected (never silently substituted)
  await assert.rejects(
    () =>
      service.issueToken({
        departmentId: 2,
        patientName: 'Asha',
        patientPhone: '9876543210',
        preferredDoctorId: 11,
        actor: { id: 2, branchId: 1, role: 'receptionist' },
      }),
    ConflictError
  );

  // Manual override CANNOT bypass is_accepting_walk_ins = 0
  await assert.rejects(
    () =>
      service.issueToken({
        departmentId: 2,
        patientName: 'Asha',
        patientPhone: '9876543210',
        assignedDoctorId: 11,
        actor: { id: 2, branchId: 1, role: 'receptionist' },
      }),
    ConflictError
  );

  // Preferred doctor who is unavailable is rejected
  await assert.rejects(
    () =>
      service.issueToken({
        departmentId: 2,
        patientName: 'Asha',
        patientPhone: '9876543210',
        preferredDoctorId: 12,
        actor: { id: 2, branchId: 1, role: 'receptionist' },
      }),
    ConflictError
  );

  // Explicit assignment / manual override permits 'busy' doctor and preserves preferredDoctorId separately
  const created = await service.issueToken({
    departmentId: 2,
    patientName: 'Asha',
    patientPhone: '9876543210',
    preferredDoctorId: 12,
    assignedDoctorId: 10,
    actor: { id: 2, branchId: 1, role: 'receptionist' },
  });
  assert.equal(lastInsertParams[8], 10);
  assert.equal(lastInsertParams[9], 12);
  assert.equal(lastInsertParams[10], 'manual');
  assert.equal(created.assignedDoctorId, 10);
  assert.equal(created.preferredDoctorId, 12);
  assert.equal(created.assignmentSource, 'manual');
});

test('issueToken auto-assignment selects least-loaded available doctor in multi_doctor, rejects 409 if none, and falls back to unassigned in single_doctor', async () => {
  let assignmentMode = 'multi_doctor';
  let candidates = [{ id: 10 }, { id: 11 }];
  let loads = [
    { assigned_doctor_id: 10, active_count: 3 },
    { assigned_doctor_id: 11, active_count: 1 },
  ];
  let lastInsertParams = null;

  const service = createTokenService({
    query: async () => [
      {
        id: 202,
        branch_id: 1,
        department_id: 2,
        department_code: 'CARD',
        department_name: 'Cardiology',
        queue_date: '2026-12-18',
        sequence_number: 2,
        token_number: 'CARD-002',
        patient_name: 'Vikram',
        patient_phone: '9876543210',
        priority: 'normal',
        status: 'waiting',
        assigned_doctor_id: lastInsertParams?.[8] ?? null,
        preferred_doctor_id: lastInsertParams?.[9] ?? null,
        assignment_source: lastInsertParams?.[10] ?? 'unassigned',
        reassignment_required: 0,
        created_at: '2026-12-18T10:00:00.000Z',
        updated_at: '2026-12-18T10:00:00.000Z',
      },
    ],
    withTransaction: async (fn) =>
      fn({
        execute: async (sql, params = []) => {
          if (sql.includes('FROM departments')) {
            return [[{ id: 2, branch_id: 1, code: 'CARD', name: 'Cardiology', assignment_mode: assignmentMode, is_active: 1, branch_is_active: 1, branch_timezone: 'Asia/Kolkata' }]];
          }
          if (sql.includes('FROM doctor_profiles dp')) {
            return [candidates];
          }
          if (sql.includes('GROUP BY assigned_doctor_id')) {
            return [loads];
          }
          if (sql.includes('FROM queue_counters')) {
            return [[{ last_seq: 1 }]];
          }
          if (sql.includes('INSERT INTO tokens')) {
            lastInsertParams = params;
            return [{ insertId: 202 }];
          }
          return [{}];
        },
      }),
    recordAuditLog: async () => 1,
    emitPublicQueueUpdate: () => {},
  });

  const autoMulti = await service.issueToken({
    departmentId: 2,
    patientName: 'Vikram',
    patientPhone: '9876543210',
    actor: { id: 2, branchId: 1, role: 'receptionist' },
  });
  assert.equal(autoMulti.assignedDoctorId, 11);
  assert.equal(autoMulti.assignmentSource, 'auto');

  candidates = [];
  await assert.rejects(
    () =>
      service.issueToken({
        departmentId: 2,
        patientName: 'Vikram',
        patientPhone: '9876543210',
        actor: { id: 2, branchId: 1, role: 'receptionist' },
      }),
    ConflictError
  );

  assignmentMode = 'single_doctor';
  const unassignedSingle = await service.issueToken({
    departmentId: 2,
    patientName: 'Vikram',
    patientPhone: '9876543210',
    actor: { id: 2, branchId: 1, role: 'receptionist' },
  });
  assert.equal(unassignedSingle.assignedDoctorId, null);
  assert.equal(unassignedSingle.assignmentSource, 'unassigned');
});

test('callNextToken requires available doctor, enforces multi_doctor isolation, and requires doctorId for receptionist in multi_doctor', async () => {
  let docAvailability = 'busy';
  const queries = [];

  const service = createTokenService({
    query: async () => [],
    withTransaction: async (fn) =>
      fn({
        execute: async (sql, params = []) => {
          queries.push({ sql, params });
          if (sql.includes('FROM departments')) {
            return [[{ id: 2, branch_id: 1, code: 'CARD', name: 'Cardiology', assignment_mode: 'multi_doctor', is_active: 1, branch_is_active: 1, branch_timezone: 'Asia/Kolkata' }]];
          }
          if (sql.includes('FROM tokens')) {
            return [[]];
          }
          return [{}];
        },
      }),
    resolveDoctorAccount: async () => ({
      doctorProfileId: 42,
      staffUserId: 7,
      branchId: 1,
      departmentId: 2,
      availabilityStatus: docAvailability,
    }),
  });

  // Busy doctor cannot call next
  await assert.rejects(
    () => service.callNextToken({ departmentId: 2, actor: { id: 7, branchId: 1, role: 'doctor', departmentId: 2 } }),
    ConflictError
  );

  // Receptionist without doctorId in multi_doctor gets ValidationError
  await assert.rejects(
    () => service.callNextToken({ departmentId: 2, actor: { id: 2, branchId: 1, role: 'receptionist' } }),
    ValidationError
  );

  // Available doctor executes doctor-scoped call-next SQL filtering assigned_doctor_id = 42 AND reassignment_required = 0
  docAvailability = 'available';
  await assert.rejects(
    () => service.callNextToken({ departmentId: 2, actor: { id: 7, branchId: 1, role: 'doctor', departmentId: 2 } }),
    /No waiting tokens/
  );
  const selectTokens = queries.find((q) => q.sql.includes("AND status = 'waiting'"));
  assert.ok(selectTokens.sql.includes('assigned_doctor_id = ? AND reassignment_required = 0'));
  assert.equal(selectTokens.params[selectTokens.params.length - 1], 42);
});

test('updateTokenStatus enforces Milestone 3B role restrictions, ownership, reassignment lock, and assignment bypass block', async () => {
  let tokenRow = {
    id: 88,
    branch_id: 1,
    department_id: 2,
    token_number: 'CARD-008',
    status: 'called',
    assigned_doctor_id: 42,
    reassignment_required: 0,
    notes: null,
  };

  const service = createTokenService({
    withTransaction: async (fn) =>
      fn({
        execute: async (sql) => {
          if (sql.includes('FROM departments')) {
            return [[{ id: 2, branch_id: 1, assignment_mode: 'multi_doctor', is_active: 1, branch_is_active: 1 }]];
          }
          if (sql.includes('FROM tokens')) {
            return [[tokenRow]];
          }
          return [{}];
        },
      }),
    resolveDoctorAccount: async () => ({ doctorProfileId: 99, staffUserId: 8, branchId: 1, departmentId: 2 }),
  });

  // Bypass via assignedDoctorId must be rejected
  await assert.rejects(
    () =>
      service.updateTokenStatus({
        tokenId: 88,
        status: 'waiting',
        assignedDoctorId: 99,
        actor: { id: 2, branchId: 1, role: 'receptionist' },
      }),
    ValidationError
  );

  // Receptionist receives 403 on clinical progression transitions
  await assert.rejects(
    () =>
      service.updateTokenStatus({
        tokenId: 88,
        status: 'in_consultation',
        actor: { id: 2, branchId: 1, role: 'receptionist' },
      }),
    ForbiddenError
  );

  tokenRow = { ...tokenRow, status: 'in_consultation' };
  await assert.rejects(
    () =>
      service.updateTokenStatus({
        tokenId: 88,
        status: 'completed',
        actor: { id: 2, branchId: 1, role: 'receptionist' },
      }),
    ForbiddenError
  );

  // Different doctor receives 403 on another doctor's token
  tokenRow = { ...tokenRow, status: 'called', assigned_doctor_id: 42 };
  await assert.rejects(
    () =>
      service.updateTokenStatus({
        tokenId: 88,
        status: 'in_consultation',
        actor: { id: 8, branchId: 1, role: 'doctor', departmentId: 2 },
      }),
    ForbiddenError
  );

  // Flagged token cannot progress until reassigned (doctor/admin both blocked except cancel)
  tokenRow = { ...tokenRow, reassignment_required: 1 };
  await assert.rejects(
    () =>
      service.updateTokenStatus({
        tokenId: 88,
        status: 'in_consultation',
        actor: { id: 1, branchId: 1, role: 'admin' },
      }),
    ConflictError
  );
});

test('reassignToken writes immutable ledger, transitions called to waiting, clears reassignment flags, and preserves preferred_doctor_id', async () => {
  const executed = [];
  const audits = [];
  const emitted = [];

  const service = createTokenService({
    query: async (sql) => {
      if (sql.includes('FROM token_reassignments')) {
        return [
          {
            id: 501,
            branch_id: 1,
            token_id: 88,
            department_id: 2,
            from_doctor_id: 42,
            to_doctor_id: 43,
            reassigned_by: 2,
            reason: 'Dr. Rao went off duty',
            created_at: '2026-12-18T11:00:00.000Z',
            from_doctor_name: 'Dr. Rao',
            to_doctor_name: 'Dr. Meera',
            reassigned_by_name: 'Front Desk',
          },
        ];
      }
      return [
        {
          id: 88,
          branch_id: 1,
          department_id: 2,
          department_code: 'CARD',
          department_name: 'Cardiology',
          queue_date: '2026-12-18',
          sequence_number: 8,
          token_number: 'CARD-008',
          patient_name: 'Asha',
          patient_phone: '9876543210',
          priority: 'normal',
          status: 'waiting',
          assigned_doctor_id: 43,
          preferred_doctor_id: 42,
          assignment_source: 'manual',
          reassignment_required: 0,
          reassignment_reason: null,
          created_at: '2026-12-18T10:00:00.000Z',
          updated_at: '2026-12-18T11:00:00.000Z',
        },
      ];
    },
    withTransaction: async (fn) =>
      fn({
        execute: async (sql, params = []) => {
          executed.push({ sql, params });
          if (sql.includes('FROM departments')) {
            return [[{ id: 2, branch_id: 1, assignment_mode: 'multi_doctor', is_active: 1, branch_is_active: 1 }]];
          }
          if (sql.includes('FROM doctor_profiles dp')) {
            return [[{ id: 43, staff_user_id: 12, branch_id: 1, department_id: 2, availability_status: 'busy', is_accepting_walk_ins: 1, is_active: 1, role: 'doctor', staff_is_active: 1 }]];
          }
          if (sql.includes('FROM tokens')) {
            return [[{ id: 88, branch_id: 1, department_id: 2, token_number: 'CARD-008', status: 'called', assigned_doctor_id: 42, preferred_doctor_id: 42, reassignment_required: 1 }]];
          }
          if (sql.includes('INSERT INTO token_reassignments')) {
            return [{ insertId: 501 }];
          }
          return [{}];
        },
      }),
    recordAuditLog: async (event) => {
      audits.push(event);
      return 1;
    },
    emitPublicQueueUpdate: (eventName, payload) => {
      emitted.push({ eventName, safe: sanitizePublicQueuePayload({ ...payload, eventType: eventName }) });
    },
  });

  await assert.rejects(
    () =>
      service.reassignToken({
        tokenId: 88,
        toDoctorId: 43,
        reason: 'Doctor cannot reassign',
        actor: { id: 7, branchId: 1, role: 'doctor', departmentId: 2 },
      }),
    ForbiddenError
  );

  const result = await service.reassignToken({
    tokenId: 88,
    toDoctorId: 43,
    reason: 'Dr. Rao went off duty',
    actor: { id: 2, branchId: 1, role: 'receptionist' },
  });

  const updateTokensCall = executed.find((c) => c.sql.includes('UPDATE tokens'));
  assert.ok(updateTokensCall.sql.includes("assignment_source = 'manual'"));
  assert.ok(updateTokensCall.sql.includes('reassignment_required = 0'));
  assert.ok(updateTokensCall.sql.includes('called_at = NULL'));
  assert.equal(updateTokensCall.sql.includes('preferred_doctor_id'), false);
  assert.equal(updateTokensCall.params[0], 43);
  assert.equal(updateTokensCall.params[1], 'waiting');

  const insertLedgerCall = executed.find((c) => c.sql.includes('INSERT INTO token_reassignments'));
  assert.deepEqual(insertLedgerCall.params, [1, 88, 2, 42, 43, 2, 'Dr. Rao went off duty']);

  assert.equal(audits[0].action, 'TOKEN_REASSIGNED');
  assert.equal(result.token.preferredDoctorId, 42);
  assert.equal(result.token.assignedDoctorId, 43);
  assert.equal(result.token.status, 'waiting');
  assert.equal(result.reassignment.fromDoctorId, 42);
  assert.equal(result.reassignment.toDoctorId, 43);
  assert.equal(emitted[0].safe.token.reassignmentRequired, false);
});

test('listTokenReassignments blocks doctors in multi_doctor not assigned to or in history of token', async () => {
  const service = createTokenService({
    query: async (sql) => {
      if (sql.includes('FROM tokens t')) {
        return [{ id: 88, branch_id: 1, department_id: 2, assigned_doctor_id: 42, assignment_mode: 'multi_doctor' }];
      }
      return [];
    },
    resolveDoctorAccount: async () => ({ doctorProfileId: 99, staffUserId: 9, branchId: 1, departmentId: 2 }),
  });

  await assert.rejects(
    () => service.listTokenReassignments({ tokenId: 88, actor: { id: 9, branchId: 1, role: 'doctor', departmentId: 2 } }),
    ForbiddenError
  );
});
