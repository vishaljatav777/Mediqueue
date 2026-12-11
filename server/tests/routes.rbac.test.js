import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { createApp } from '../src/app.js';

const TEST_SECRET = 'mediqueue-test-secret-minimum-32-characters-long';

const AUTH_USERS = {
  1: { id: 1, branchId: 1, role: 'admin', departmentId: null, email: 'admin@mediqueue.local', fullName: 'Admin', isActive: true, tokenVersion: 1, branchIsActive: true },
  2: { id: 2, branchId: 1, role: 'receptionist', departmentId: null, email: 'recep@mediqueue.local', fullName: 'Recep', isActive: true, tokenVersion: 1, branchIsActive: true },
  3: { id: 3, branchId: 1, role: 'doctor', departmentId: 1, email: 'doc@mediqueue.local', fullName: 'Doctor', isActive: true, tokenVersion: 1, branchIsActive: true },
};

function signToken(role, id = 1, tv = 1) {
  process.env.JWT_SECRET = TEST_SECRET;
  return jwt.sign(
    { sub: id, tv, branchId: 1, role, departmentId: null, email: `${role}@mediqueue.local`, fullName: role },
    TEST_SECRET,
    { expiresIn: '1h' }
  );
}

test('POST /api/staff enforces admin RBAC and Zod validation', async () => {
  let createdCalled = false;
  const app = createApp({
    findStaffAuthState: async (id) => AUTH_USERS[id] ?? null,
    authService: {
      createStaffUser: async (input) => {
        createdCalled = true;
        return { id: 9, ...input, isActive: true };
      },
    },
  });

  const unauthRes = await request(app).post('/api/staff').send({});
  assert.equal(unauthRes.status, 401);

  const receptionistRes = await request(app)
    .post('/api/staff')
    .set('Authorization', `Bearer ${signToken('receptionist', 2)}`)
    .send({
      fullName: 'New User',
      email: 'new@mediqueue.local',
      password: 'Password123!',
      role: 'doctor',
    });
  assert.equal(receptionistRes.status, 403);
  assert.equal(createdCalled, false);

  const badBodyRes = await request(app)
    .post('/api/staff')
    .set('Authorization', `Bearer ${signToken('admin', 1)}`)
    .send({ fullName: 'X', email: 'not-an-email', password: 'short', role: 'invalid' });
  assert.equal(badBodyRes.status, 400);
  assert.equal(badBodyRes.body.error.code, 'VALIDATION_ERROR');

  const okRes = await request(app)
    .post('/api/staff')
    .set('Authorization', `Bearer ${signToken('admin', 1)}`)
    .send({
      fullName: 'Dr. Patel',
      email: 'patel@mediqueue.local',
      password: 'Password123!',
      role: 'doctor',
      departmentId: 1,
    });
  assert.equal(okRes.status, 201);
  assert.equal(createdCalled, true);
});

test('auth session and admin revocation routes enforce authentication, validation, and RBAC', async () => {
  const calls = [];
  const app = createApp({
    findStaffAuthState: async (id) => AUTH_USERS[id] ?? null,
    authService: {
      logoutCurrentSession: async ({ actor }) => {
        calls.push(['logout', actor.id]);
        return { message: 'Logged out' };
      },
      logoutAllSessions: async ({ actor }) => {
        calls.push(['logoutAll', actor.id]);
        return { message: 'All active sessions revoked' };
      },
      changeOwnPassword: async ({ actor }) => {
        calls.push(['changePassword', actor.id]);
        return { message: 'Password changed' };
      },
      resetStaffPassword: async ({ targetUserId }) => {
        calls.push(['resetPassword', targetUserId]);
        return { id: targetUserId, isActive: true };
      },
      revokeStaffTokens: async ({ targetUserId }) => {
        calls.push(['revokeTokens', targetUserId]);
        return { message: 'Staff sessions revoked' };
      },
    },
  });

  const recepJwt = signToken('receptionist', 2);
  const adminJwt = signToken('admin', 1);

  assert.equal((await request(app).post('/api/auth/logout').set('Authorization', `Bearer ${recepJwt}`)).status, 200);
  assert.equal((await request(app).post('/api/auth/logout-all').set('Authorization', `Bearer ${recepJwt}`)).status, 200);
  assert.equal(
    (
      await request(app)
        .post('/api/auth/change-password')
        .set('Authorization', `Bearer ${recepJwt}`)
        .send({ currentPassword: 'OldPass123!', newPassword: 'NewStrongPass123!' })
    ).status,
    200
  );

  // Non-admin blocked from staff revocation/password-reset endpoints
  assert.equal(
    (await request(app).post('/api/staff/3/revoke-tokens').set('Authorization', `Bearer ${recepJwt}`)).status,
    403
  );
  assert.equal(
    (
      await request(app)
        .patch('/api/staff/3/password')
        .set('Authorization', `Bearer ${recepJwt}`)
        .send({ newPassword: 'NewStrongPass123!' })
    ).status,
    403
  );

  // Admin succeeds
  assert.equal(
    (await request(app).post('/api/staff/3/revoke-tokens').set('Authorization', `Bearer ${adminJwt}`)).status,
    200
  );
  assert.equal(
    (
      await request(app)
        .patch('/api/staff/3/password')
        .set('Authorization', `Bearer ${adminJwt}`)
        .send({ newPassword: 'NewStrongPass123!' })
    ).status,
    200
  );

  assert.deepEqual(calls, [
    ['logout', 2],
    ['logoutAll', 2],
    ['changePassword', 2],
    ['revokeTokens', 3],
    ['resetPassword', 3],
  ]);
});

test('department endpoints allow public list and restrict mutations to admin', async () => {
  const app = createApp({
    findStaffAuthState: async (id) => AUTH_USERS[id] ?? null,
    departmentService: {
      listDepartments: async () => [{ id: 1, code: 'GEN', name: 'General Medicine', isActive: true }],
      createDepartment: async ({ code, name }) => ({ id: 2, code, name, isActive: true }),
    },
  });

  const publicRes = await request(app).get('/api/departments');
  assert.equal(publicRes.status, 200);
  assert.equal(publicRes.body.departments.length, 1);

  const doctorRes = await request(app)
    .post('/api/departments')
    .set('Authorization', `Bearer ${signToken('doctor', 3)}`)
    .send({ code: 'ENT', name: 'ENT Clinic' });
  assert.equal(doctorRes.status, 403);

  const adminRes = await request(app)
    .post('/api/departments')
    .set('Authorization', `Bearer ${signToken('admin', 1)}`)
    .send({ code: 'ent', name: 'ENT Clinic' });
  assert.equal(adminRes.status, 201);
  assert.equal(adminRes.body.department.code, 'ENT');
});
