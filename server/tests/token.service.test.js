import test from 'node:test';
import assert from 'node:assert/strict';
import { createTokenService } from '../src/services/token.service.js';
import { sanitizePublicQueuePayload } from '../src/socket/sanitizer.js';
import { ConflictError, ForbiddenError } from '../src/utils/errors.js';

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
