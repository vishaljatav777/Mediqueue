import test from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { createAuthService } from '../src/services/auth.service.js';
import { ConflictError, ForbiddenError, UnauthorizedError } from '../src/utils/errors.js';

const TEST_JWT_SECRET = 'mediqueue-test-secret-minimum-32-characters-long';

test('loginStaff verifies password, signs JWT, records audit log, and strips password_hash', async () => {
  const passwordHash = await bcrypt.hash('StrongPass123!', 4);
  const auditEvents = [];

  const service = createAuthService({
    query: async () => [
      {
        id: 1,
        full_name: 'Dr. Asha',
        email: 'asha@mediqueue.local',
        password_hash: passwordHash,
        role: 'doctor',
        department_id: 2,
        department_code: 'CARD',
        department_name: 'Cardiology',
        is_active: 1,
        created_at: '2026-12-08T10:00:00.000Z',
      },
    ],
    recordAuditLog: async (event) => {
      auditEvents.push(event);
      return 1;
    },
    jwtConfigProvider: () => ({ secret: TEST_JWT_SECRET, expiresIn: '1h' }),
  });

  const result = await service.loginStaff({
    email: 'Asha@MediQueue.local',
    password: 'StrongPass123!',
    ipAddress: '127.0.0.1',
  });

  assert.ok(result.token);
  assert.equal(result.user.id, 1);
  assert.equal(result.user.role, 'doctor');
  assert.equal('password_hash' in result.user, false);
  assert.equal(auditEvents.length, 1);
  assert.equal(auditEvents[0].action, 'STAFF_LOGIN');
});

test('loginStaff rejects wrong password and deactivated accounts', async () => {
  const passwordHash = await bcrypt.hash('StrongPass123!', 4);

  const service = createAuthService({
    query: async () => [
      {
        id: 2,
        full_name: 'Inactive Staff',
        email: 'inactive@mediqueue.local',
        password_hash: passwordHash,
        role: 'receptionist',
        department_id: null,
        is_active: 0,
      },
    ],
    recordAuditLog: async () => 1,
    jwtConfigProvider: () => ({ secret: TEST_JWT_SECRET, expiresIn: '1h' }),
  });

  await assert.rejects(
    () => service.loginStaff({ email: 'inactive@mediqueue.local', password: 'WrongPassword' }),
    UnauthorizedError
  );

  await assert.rejects(
    () => service.loginStaff({ email: 'inactive@mediqueue.local', password: 'StrongPass123!' }),
    ForbiddenError
  );
});

test('updateStaffActiveStatus blocks self-deactivation', async () => {
  const service = createAuthService({
    query: async () => [],
    withTransaction: async () => {},
    recordAuditLog: async () => 1,
  });

  await assert.rejects(
    () =>
      service.updateStaffActiveStatus({
        targetUserId: 5,
        isActive: false,
        actor: { id: 5, role: 'admin' },
      }),
    ConflictError
  );
});

test('createStaffUser hashes password inside transaction and logs audit event', async () => {
  const executedQueries = [];
  const auditEvents = [];

  const service = createAuthService({
    query: async (_sql, params) => [
      {
        id: params[0],
        full_name: 'Front Desk',
        email: 'desk@mediqueue.local',
        role: 'receptionist',
        department_id: 1,
        department_code: 'GEN',
        department_name: 'General Medicine',
        is_active: 1,
        created_at: '2026-12-08T10:00:00.000Z',
      },
    ],
    withTransaction: async (fn) => {
      const connection = {
        execute: async (sql, params) => {
          executedQueries.push({ sql, params });
          if (sql.includes('FROM departments')) {
            return [[{ id: 1 }]];
          }
          return [{ insertId: 12 }];
        },
      };
      return fn(connection);
    },
    recordAuditLog: async (event) => {
      auditEvents.push(event);
      return 1;
    },
  });

  const user = await service.createStaffUser({
    fullName: 'Front Desk',
    email: 'Desk@MediQueue.local',
    password: 'Password123!',
    role: 'receptionist',
    departmentId: 1,
    actor: { id: 1, role: 'admin' },
  });

  assert.equal(user.id, 12);
  assert.equal(user.email, 'desk@mediqueue.local');
  assert.equal('password_hash' in user, false);
  const insertCall = executedQueries.find((q) => q.sql.includes('INSERT INTO staff_users'));
  assert.ok(insertCall);
  assert.notEqual(insertCall.params[2], 'Password123!');
  assert.equal(auditEvents[0].action, 'STAFF_USER_CREATED');
});


test('loginStaff embeds token_version (tv) in JWT and rejects inactive branches', async () => {
  const jwt = (await import('jsonwebtoken')).default;
  const passwordHash = await bcrypt.hash('StrongPass123!', 4);

  let branchIsActive = 1;
  const service = createAuthService({
    query: async () => [
      {
        id: 3,
        branch_id: 2,
        full_name: 'Desk Staff',
        email: 'desk2@mediqueue.local',
        password_hash: passwordHash,
        role: 'receptionist',
        department_id: null,
        is_active: 1,
        token_version: 4,
        branch_is_active: branchIsActive,
      },
    ],
    recordAuditLog: async () => 1,
    jwtConfigProvider: () => ({ secret: TEST_JWT_SECRET, expiresIn: '1h' }),
  });

  const result = await service.loginStaff({
    email: 'desk2@mediqueue.local',
    password: 'StrongPass123!',
  });
  const decoded = jwt.verify(result.token, TEST_JWT_SECRET);
  assert.equal(decoded.tv, 4);
  assert.equal(decoded.branchId, 2);

  branchIsActive = 0;
  await assert.rejects(
    () => service.loginStaff({ email: 'desk2@mediqueue.local', password: 'StrongPass123!' }),
    ForbiddenError
  );
});

test('logoutCurrentSession, logoutAllSessions, changeOwnPassword, resetStaffPassword, and revokeStaffTokens increment token_version transactionally', async () => {
  const oldHash = await bcrypt.hash('OldPass123!', 4);
  const executed = [];
  const audits = [];

  const service = createAuthService({
    query: async () => [
      {
        id: 7,
        branch_id: 1,
        full_name: 'Staff',
        email: 'staff@mediqueue.local',
        role: 'receptionist',
        department_id: null,
        is_active: 1,
      },
    ],
    withTransaction: async (fn) =>
      fn({
        execute: async (sql, params) => {
          executed.push({ sql, params });
          if (sql.includes('SELECT id, branch_id')) {
            return [[{ id: 7, branch_id: 1, password_hash: oldHash, is_active: 1 }]];
          }
          return [{}];
        },
      }),
    recordAuditLog: async (entry) => {
      audits.push(entry);
      return 1;
    },
  });

  await service.logoutCurrentSession({ actor: { id: 7, branchId: 1, role: 'receptionist' } });
  await service.logoutAllSessions({ actor: { id: 7, branchId: 1, role: 'receptionist' } });
  await service.changeOwnPassword({
    currentPassword: 'OldPass123!',
    newPassword: 'NewStrongPass123!',
    actor: { id: 7, branchId: 1, role: 'receptionist' },
  });
  await service.resetStaffPassword({
    targetUserId: 7,
    newPassword: 'AdminResetPass123!',
    actor: { id: 1, branchId: 1, role: 'admin' },
  });
  await service.revokeStaffTokens({
    targetUserId: 7,
    actor: { id: 1, branchId: 1, role: 'admin' },
  });

  const tvUpdates = executed.filter((e) => e.sql.includes('token_version = token_version + 1'));
  assert.equal(tvUpdates.length, 5);
  assert.deepEqual(
    audits.map((a) => a.action),
    [
      'STAFF_LOGOUT',
      'STAFF_LOGOUT_ALL',
      'STAFF_PASSWORD_CHANGED',
      'STAFF_PASSWORD_RESET',
      'STAFF_TOKENS_REVOKED',
    ]
  );

  await assert.rejects(
    () =>
      service.changeOwnPassword({
        currentPassword: 'WrongPassword',
        newPassword: 'NewStrongPass123!',
        actor: { id: 7, branchId: 1, role: 'receptionist' },
      }),
    UnauthorizedError
  );
});
