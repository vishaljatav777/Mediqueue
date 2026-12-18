import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { createApp } from '../src/app.js';

const TEST_SECRET = 'mediqueue-test-secret-minimum-32-characters-long';

const AUTH_USERS = {
  1: { id: 1, branchId: 1, role: 'admin', departmentId: null, email: 'admin@mediqueue.local', fullName: 'Admin', isActive: true, tokenVersion: 1, branchIsActive: true },
  2: { id: 2, branchId: 1, role: 'receptionist', departmentId: null, email: 'recep@mediqueue.local', fullName: 'Recep', isActive: true, tokenVersion: 1, branchIsActive: true },
  4: { id: 4, branchId: 1, role: 'doctor', departmentId: 1, email: 'doc@mediqueue.local', fullName: 'Doctor', isActive: true, tokenVersion: 1, branchIsActive: true },
};

function signToken(role, id = 1, departmentId = 1) {
  process.env.JWT_SECRET = TEST_SECRET;
  return jwt.sign(
    { sub: id, tv: 1, branchId: 1, role, departmentId, email: `${role}@mediqueue.local`, fullName: role },
    TEST_SECRET,
    { expiresIn: '1h' }
  );
}

test('public queue and token tracking routes validate input and return sanitized payloads', async () => {
  const app = createApp({
    findStaffAuthState: async (id) => AUTH_USERS[id] ?? null,
    tokenService: {
      listPublicQueues: async () => ({
        queueDate: '2026-12-08',
        tokens: [{ id: 1, tokenNumber: 'GEN-001', status: 'called' }],
      }),
      trackPublicToken: async ({ tokenNumber }) => ({
        token: { id: 1, tokenNumber, status: 'waiting' },
        aheadCount: 1,
      }),
    },
  });

  const queueRes = await request(app).get('/api/queues/public');
  assert.equal(queueRes.status, 200);
  assert.equal(queueRes.body.tokens[0].tokenNumber, 'GEN-001');

  const invalidTrack = await request(app).get('/api/tokens/track?tokenNumber=bad');
  assert.equal(invalidTrack.status, 400);

  const validTrack = await request(app).get('/api/tokens/track?tokenNumber=gen-001');
  assert.equal(validTrack.status, 200);
  assert.equal(validTrack.body.token.tokenNumber, 'GEN-001');
  assert.equal(validTrack.body.aheadCount, 1);
});

test('POST /api/tokens allows receptionist/admin and rejects doctor/unauthenticated', async () => {
  let issued = false;
  const app = createApp({
    findStaffAuthState: async (id) => AUTH_USERS[id] ?? null,
    tokenService: {
      issueToken: async (input) => {
        issued = true;
        return { id: 10, tokenNumber: 'GEN-001', ...input };
      },
    },
  });

  const payload = {
    departmentId: 1,
    patientName: 'Sita Sharma',
    patientPhone: '+919876543210',
    priority: 'normal',
  };

  const unauthRes = await request(app).post('/api/tokens').send(payload);
  assert.equal(unauthRes.status, 401);

  const doctorRes = await request(app)
    .post('/api/tokens')
    .set('Authorization', `Bearer ${signToken('doctor', 4, 1)}`)
    .send(payload);
  assert.equal(doctorRes.status, 403);
  assert.equal(issued, false);

  const recepRes = await request(app)
    .post('/api/tokens')
    .set('Authorization', `Bearer ${signToken('receptionist', 2, null)}`)
    .send(payload);
  assert.equal(recepRes.status, 201);
  assert.equal(issued, true);
});

test('POST /api/tokens/call-next and PATCH /api/tokens/:id/status enforce staff auth', async () => {
  const app = createApp({
    findStaffAuthState: async (id) => AUTH_USERS[id] ?? null,
    tokenService: {
      callNextToken: async ({ departmentId }) => ({ id: 3, departmentId, status: 'called' }),
      updateTokenStatus: async ({ tokenId, status }) => ({ id: tokenId, status }),
    },
  });

  const callNextRes = await request(app)
    .post('/api/tokens/call-next')
    .set('Authorization', `Bearer ${signToken('doctor', 4, 1)}`)
    .send({ departmentId: 1 });
  assert.equal(callNextRes.status, 200);
  assert.equal(callNextRes.body.token.status, 'called');

  const patchRes = await request(app)
    .patch('/api/tokens/3/status')
    .set('Authorization', `Bearer ${signToken('doctor', 4, 1)}`)
    .send({ status: 'in_consultation' });
  assert.equal(patchRes.status, 200);
  assert.equal(patchRes.body.token.status, 'in_consultation');
});

test('PATCH /api/tokens/:id/status rejects assignedDoctorId bypass and reassignment routes enforce RBAC and validation', async () => {
  let reassignPayload = null;
  const app = createApp({
    findStaffAuthState: async (id) => AUTH_USERS[id] ?? null,
    tokenService: {
      reassignToken: async (input) => {
        reassignPayload = input;
        return {
          token: { id: input.tokenId, status: 'waiting', assignedDoctorId: input.toDoctorId },
          reassignment: { id: 11, tokenId: input.tokenId, toDoctorId: input.toDoctorId, reason: input.reason },
        };
      },
      listTokenReassignments: async ({ tokenId }) => [
        { id: 11, tokenId, fromDoctorId: 4, toDoctorId: 5, reason: 'Doctor unavailable' },
      ],
    },
  });

  // assignedDoctorId on status endpoint must be rejected by Zod (.strict() / forbidden schema) with 400
  const bypassRes = await request(app)
    .patch('/api/tokens/3/status')
    .set('Authorization', `Bearer ${signToken('receptionist', 2, null)}`)
    .send({ status: 'waiting', assignedDoctorId: 5 });
  assert.equal(bypassRes.status, 400);
  assert.equal(bypassRes.body.error.code, 'VALIDATION_ERROR');

  // Doctor receives 403 on PATCH /api/tokens/:id/reassign
  const docReassignRes = await request(app)
    .patch('/api/tokens/3/reassign')
    .set('Authorization', `Bearer ${signToken('doctor', 4, 1)}`)
    .send({ toDoctorId: 5, reason: 'Doctor is unavailable' });
  assert.equal(docReassignRes.status, 403);

  // Short/missing reason fails Zod validation
  const invalidReasonRes = await request(app)
    .patch('/api/tokens/3/reassign')
    .set('Authorization', `Bearer ${signToken('receptionist', 2, null)}`)
    .send({ toDoctorId: 5, reason: 'ok' });
  assert.equal(invalidReasonRes.status, 400);
  assert.equal(invalidReasonRes.body.error.code, 'VALIDATION_ERROR');

  // Receptionist reassignment succeeds
  const validReassignRes = await request(app)
    .patch('/api/tokens/3/reassign')
    .set('Authorization', `Bearer ${signToken('receptionist', 2, null)}`)
    .send({ toDoctorId: 5, reason: 'Primary doctor is off duty' });
  assert.equal(validReassignRes.status, 200);
  assert.equal(reassignPayload.tokenId, 3);
  assert.equal(reassignPayload.toDoctorId, 5);
  assert.equal(validReassignRes.body.reassignment.id, 11);

  // Ledger history requires auth and allows receptionist/doctor/admin
  const unauthHistoryRes = await request(app).get('/api/tokens/3/reassignments');
  assert.equal(unauthHistoryRes.status, 401);

  const authHistoryRes = await request(app)
    .get('/api/tokens/3/reassignments')
    .set('Authorization', `Bearer ${signToken('receptionist', 2, null)}`);
  assert.equal(authHistoryRes.status, 200);
  assert.equal(authHistoryRes.body.reassignments.length, 1);
});
