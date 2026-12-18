import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { sanitizePublicQueuePayload, sanitizePublicToken } from '../src/socket/sanitizer.js';
import { createSocketAuthMiddleware } from '../src/socket/index.js';
import { redactPii } from '../src/utils/logger.js';

const SOCKET_TEST_SECRET = 'mediqueue-socket-test-secret-at-least-32-chars';

test('sanitizePublicToken strips patient phone numbers and internal notes', () => {
  const rawToken = {
    id: 42,
    department_id: 3,
    department_code: 'GEN',
    department_name: 'General Medicine',
    token_number: 'GEN-014',
    sequence_number: 14,
    patient_name: 'Jane Doe',
    patient_phone: '+919876543210',
    phone: '9876543210',
    notes: 'Private clinical triage note',
    priority: 'normal',
    status: 'waiting',
    assigned_doctor_id: null,
    created_at: '2026-12-08T10:00:00.000Z',
  };

  const sanitized = sanitizePublicToken(rawToken);

  assert.equal(sanitized.id, 42);
  assert.equal(sanitized.tokenNumber, 'GEN-014');
  assert.equal(sanitized.status, 'waiting');
  assert.equal('patient_phone' in sanitized, false);
  assert.equal('patientPhone' in sanitized, false);
  assert.equal('phone' in sanitized, false);
  assert.equal('patient_name' in sanitized, false);
  assert.equal('notes' in sanitized, false);
});

test('sanitizePublicQueuePayload sanitizes token lists without leaking PII', () => {
  const payload = sanitizePublicQueuePayload({
    eventType: 'queue:updated',
    departmentId: 3,
    tokens: [
      { id: 1, token_number: 'GEN-001', sequence_number: 1, priority: 'priority', status: 'called', patient_phone: '9999999999' },
      { id: 2, token_number: 'GEN-002', sequence_number: 2, priority: 'normal', status: 'waiting', patientPhone: '8888888888' },
    ],
  });

  assert.equal(payload.tokens.length, 2);
  for (const item of payload.tokens) {
    assert.equal('patient_phone' in item, false);
    assert.equal('patientPhone' in item, false);
  }
});

test('redactPii masks sensitive keys recursively', () => {
  const redacted = redactPii({
    action: 'CREATE_TOKEN',
    patient_phone: '9876543210',
    nested: { password: 'secret', authorization: 'Bearer abc' },
  });

  assert.equal(redacted.action, 'CREATE_TOKEN');
  assert.equal(redacted.patient_phone, '[REDACTED]');
  assert.equal(redacted.nested.password, '[REDACTED]');
  assert.equal(redacted.nested.authorization, '[REDACTED]');
});

test('sanitizePublicToken exposes only reassignmentRequired boolean and hides internal reasons or preferences', () => {
  const sanitized = sanitizePublicToken({
    id: 50,
    department_id: 2,
    token_number: 'CARD-004',
    sequence_number: 4,
    priority: 'normal',
    status: 'waiting',
    assigned_doctor_id: 10,
    preferred_doctor_id: 9,
    reassignment_required: 1,
    reassignment_reason: 'Doctor called into emergency OT',
    patient_name: 'Private Name',
    patient_phone: '9876543210',
    notes: 'Private clinical note',
  });

  assert.equal(sanitized.reassignmentRequired, true);
  assert.equal('reassignment_reason' in sanitized, false);
  assert.equal('reassignmentReason' in sanitized, false);
  assert.equal('preferred_doctor_id' in sanitized, false);
  assert.equal('preferredDoctorId' in sanitized, false);
  assert.equal('patient_phone' in sanitized, false);
  assert.equal('patient_name' in sanitized, false);
  assert.equal('notes' in sanitized, false);
});

test('createSocketAuthMiddleware enforces DB token_version, active staff, and active branch on /staff sockets', async () => {
  const staffState = {
    id: 2,
    branchId: 1,
    role: 'receptionist',
    departmentId: null,
    email: 'recep@mediqueue.local',
    fullName: 'Front Desk',
    isActive: true,
    tokenVersion: 3,
    branchIsActive: true,
  };

  const middleware = createSocketAuthMiddleware({
    findStaffAuthState: async () => ({ ...staffState }),
    jwtConfigProvider: () => ({ secret: SOCKET_TEST_SECRET }),
  });

  const validJwt = jwt.sign({ sub: 2, tv: 3, branchId: 1, role: 'receptionist' }, SOCKET_TEST_SECRET);
  const staleJwt = jwt.sign({ sub: 2, tv: 2, branchId: 1, role: 'receptionist' }, SOCKET_TEST_SECRET);
  const legacyJwt = jwt.sign({ sub: 2, branchId: 1, role: 'receptionist' }, SOCKET_TEST_SECRET);

  // Missing token rejected
  await new Promise((resolve) => {
    middleware({ handshake: {}, data: {} }, (err) => {
      assert.match(err.message, /UNAUTHORIZED/);
      resolve();
    });
  });

  // Legacy token without tv rejected
  await new Promise((resolve) => {
    middleware({ handshake: { auth: { token: legacyJwt } }, data: {} }, (err) => {
      assert.match(err.message, /UNAUTHORIZED/);
      resolve();
    });
  });

  // Stale tv rejected
  await new Promise((resolve) => {
    middleware({ handshake: { auth: { token: staleJwt } }, data: {} }, (err) => {
      assert.match(err.message, /revoked/i);
      resolve();
    });
  });

  // Valid token accepted and hydrates socket.data.user
  const goodSocket = { handshake: { auth: { token: validJwt } }, data: {} };
  await new Promise((resolve) => {
    middleware(goodSocket, (err) => {
      assert.equal(err, undefined);
      assert.equal(goodSocket.data.user.id, 2);
      assert.equal(goodSocket.data.user.branchId, 1);
      resolve();
    });
  });

  // Deactivated staff rejected
  staffState.isActive = false;
  await new Promise((resolve) => {
    middleware({ handshake: { headers: { authorization: `Bearer ${validJwt}` } }, data: {} }, (err) => {
      assert.match(err.message, /FORBIDDEN: Staff account is deactivated/);
      resolve();
    });
  });

  // Deactivated branch rejected
  staffState.isActive = true;
  staffState.branchIsActive = false;
  await new Promise((resolve) => {
    middleware({ handshake: { auth: { token: validJwt } }, data: {} }, (err) => {
      assert.match(err.message, /FORBIDDEN: Hospital branch is inactive/);
      resolve();
    });
  });
});
