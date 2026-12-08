import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { createApp } from '../src/app.js';

const TEST_SECRET = 'mediqueue-test-secret-minimum-32-characters-long';

function signToken(role, id = 1) {
  process.env.JWT_SECRET = TEST_SECRET;
  return jwt.sign(
    { sub: id, role, departmentId: null, email: `${role}@mediqueue.local`, fullName: role },
    TEST_SECRET,
    { expiresIn: '1h' }
  );
}

test('POST /api/staff enforces admin RBAC and Zod validation', async () => {
  let createdCalled = false;
  const app = createApp({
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

test('department endpoints allow public list and restrict mutations to admin', async () => {
  const app = createApp({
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
