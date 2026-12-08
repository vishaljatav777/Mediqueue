import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { createApp } from '../src/app.js';

const TEST_SECRET = 'mediqueue-test-secret-minimum-32-characters-long';

function signToken(role, id = 1, departmentId = 1) {
  process.env.JWT_SECRET = TEST_SECRET;
  return jwt.sign(
    { sub: id, role, departmentId, email: `${role}@mediqueue.local`, fullName: role },
    TEST_SECRET,
    { expiresIn: '1h' }
  );
}

test('public queue and token tracking routes validate input and return sanitized payloads', async () => {
  const app = createApp({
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
