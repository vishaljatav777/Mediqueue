import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { loadEnv } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { createBranchService } from '../src/services/branch.service.js';
import { createTokenService } from '../src/services/token.service.js';
import { formatQueueDate, isValidIanaTimeZone } from '../src/utils/timezone.js';
import { ForbiddenError, NotFoundError } from '../src/utils/errors.js';

const TEST_SECRET = 'mediqueue-test-secret-minimum-32-characters-long';

test('isValidIanaTimeZone validates canonical IANA zones and rejects abbreviations/invalid names', () => {
  assert.equal(isValidIanaTimeZone('UTC'), true);
  assert.equal(isValidIanaTimeZone('Asia/Kolkata'), true);
  assert.equal(isValidIanaTimeZone('America/New_York'), true);
  assert.equal(isValidIanaTimeZone('IST'), false);
  assert.equal(isValidIanaTimeZone('Mars/Olympus'), false);
  assert.equal(isValidIanaTimeZone(''), false);
});

test('loadEnv rejects invalid HOSPITAL_TIMEZONE and accepts valid IANA timezone', () => {
  assert.throws(() =>
    loadEnv({
      JWT_SECRET: TEST_SECRET,
      HOSPITAL_TIMEZONE: 'Mars/Olympus',
    })
  );

  const valid = loadEnv({
    JWT_SECRET: TEST_SECRET,
    HOSPITAL_TIMEZONE: 'Asia/Kolkata',
    DEFAULT_BRANCH_CODE: 'main',
  });
  assert.equal(valid.HOSPITAL_TIMEZONE, 'Asia/Kolkata');
  assert.equal(valid.DEFAULT_BRANCH_CODE, 'MAIN');
});

test('formatQueueDate rolls over at branch local midnight rather than UTC midnight', () => {
  const beforeLocalMidnight = new Date('2026-12-11T18:29:59.000Z'); // 23:59:59 IST
  const afterLocalMidnight = new Date('2026-12-11T18:30:01.000Z'); // 00:00:01 IST
  const beforeUtcMidnight = new Date('2026-12-11T23:59:59.000Z'); // 05:29:59 IST on Dec 12
  const afterUtcMidnight = new Date('2026-12-12T00:00:05.000Z'); // 05:30:05 IST on Dec 12

  assert.equal(formatQueueDate(beforeLocalMidnight, 'Asia/Kolkata'), '2026-12-11');
  assert.equal(formatQueueDate(afterLocalMidnight, 'Asia/Kolkata'), '2026-12-12');
  assert.equal(formatQueueDate(beforeUtcMidnight, 'Asia/Kolkata'), '2026-12-12');
  assert.equal(formatQueueDate(afterUtcMidnight, 'Asia/Kolkata'), '2026-12-12');
});

test('issueToken uses one consistent timestamp and rejects cross-branch departments', async () => {
  let nowCalls = 0;
  let capturedTokenDate = null;

  const service = createTokenService({
    nowProvider: () => {
      nowCalls += 1;
      // If called multiple times, date would change; single capture must hold 2026-12-11
      return nowCalls === 1
        ? new Date('2026-12-11T18:29:59.000Z')
        : new Date('2026-12-11T18:30:05.000Z');
    },
    withTransaction: async (fn) =>
      fn({
        execute: async (sql, params) => {
          if (sql.includes('FROM departments')) {
            return [[{ id: 1, branch_id: 1, code: 'GEN', name: 'General', is_active: 1, branch_timezone: 'Asia/Kolkata', branch_is_active: 1 }]];
          }
          if (sql.includes('FROM queue_counters')) {
            return [[{ last_seq: 0 }]];
          }
          if (sql.includes('INSERT INTO tokens')) {
            capturedTokenDate = params[2];
            return [{ insertId: 10 }];
          }
          return [{}];
        },
      }),
    query: async () => [
      {
        id: 10,
        branch_id: 1,
        department_id: 1,
        department_code: 'GEN',
        department_name: 'General',
        queue_date: '2026-12-11',
        sequence_number: 1,
        token_number: 'GEN-001',
        patient_name: 'Patient',
        patient_phone: '9876543210',
        priority: 'normal',
        status: 'waiting',
      },
    ],
    recordAuditLog: async () => 1,
    emitPublicQueueUpdate: () => {},
  });

  const token = await service.issueToken({
    departmentId: 1,
    patientName: 'Patient',
    patientPhone: '9876543210',
    actor: { id: 1, branchId: 1, role: 'receptionist' },
  });

  assert.equal(nowCalls, 1);
  assert.equal(capturedTokenDate, '2026-12-11');
  assert.equal(token.branchId, 1);

  const crossBranchService = createTokenService({
    withTransaction: async (fn) =>
      fn({
        execute: async () => [
          [{ id: 9, branch_id: 2, code: 'GEN', name: 'Branch 2 Gen', is_active: 1, branch_timezone: 'UTC', branch_is_active: 1 }],
        ],
      }),
  });

  await assert.rejects(
    () =>
      crossBranchService.issueToken({
        departmentId: 9,
        patientName: 'Patient',
        patientPhone: '9876543210',
        actor: { id: 1, branchId: 1, role: 'receptionist' },
      }),
    ForbiddenError
  );
});

test('branchService rejects unknown/inactive public branches and HTTP route blocks staff cross-branch request', async () => {
  const branchSvc = createBranchService({
    query: async () => [],
    branchDefaultsProvider: () => ({ defaultBranchCode: 'MAIN', defaultTimeZone: 'UTC' }),
  });

  await assert.rejects(
    () => branchSvc.resolvePublicBranchContext({ branchCode: 'UNKNOWN' }),
    NotFoundError
  );

  process.env.JWT_SECRET = TEST_SECRET;
  const branch1Jwt = jwt.sign(
    { sub: 1, tv: 1, branchId: 1, role: 'receptionist', departmentId: null, email: 'r@m.local', fullName: 'R' },
    TEST_SECRET,
    { expiresIn: '1h' }
  );

  const app = createApp({
    findStaffAuthState: async () => ({
      id: 1,
      branchId: 1,
      role: 'receptionist',
      departmentId: null,
      email: 'r@m.local',
      fullName: 'R',
      isActive: true,
      tokenVersion: 1,
      branchIsActive: true,
    }),
  });
  const res = await request(app)
    .post('/api/tokens')
    .set('Authorization', `Bearer ${branch1Jwt}`)
    .send({
      branchId: 2,
      departmentId: 1,
      patientName: 'Test Patient',
      patientPhone: '9876543210',
    });

  assert.equal(res.status, 403);
});
