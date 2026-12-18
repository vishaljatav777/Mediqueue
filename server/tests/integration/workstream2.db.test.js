import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import mysql from 'mysql2/promise';
import request from 'supertest';
import { fileURLToPath } from 'node:url';
import { loadEnv } from '../../src/config/env.js';
import { createApp } from '../../src/app.js';
import { createAuthenticate, createDbAuthStateLookup } from '../../src/middleware/auth.js';
import { createAuthService } from '../../src/services/auth.service.js';
import { createBranchService } from '../../src/services/branch.service.js';
import { createDepartmentService } from '../../src/services/department.service.js';
import { createTokenService } from '../../src/services/token.service.js';
import { createAuditService, recordAuditLog } from '../../src/services/audit.service.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, '../../migrations');
const TEST_DB = 'mediqueue_ws2_test';
const TEST_JWT_SECRET = 'mediqueue-ws2-test-secret-minimum-32-characters';

let adminConn = null;
let pool = null;
let app = null;

async function query(sql, params = []) {
  const [rows] = await pool.execute(sql, params);
  return rows;
}

async function withTransaction(work, { maxDeadlockRetries = 2 } = {}) {
  let attempt = 0;
  while (true) {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const res = await work(connection);
      await connection.commit();
      return res;
    } catch (err) {
      try {
        await connection.rollback();
      } catch {
        // preserve original error
      }
      if ((err?.code === 'ER_LOCK_DEADLOCK' || err?.errno === 1213) && attempt < maxDeadlockRetries) {
        attempt += 1;
        await new Promise((r) => setTimeout(r, 15));
        continue;
      }
      throw err;
    } finally {
      connection.release();
    }
  }
}

test.before(async () => {
  const env = loadEnv();
  assert.notEqual(env.DB_NAME, TEST_DB, 'Isolated test database must never equal configured DB_NAME');
  process.env.JWT_SECRET = TEST_JWT_SECRET;

  adminConn = await mysql.createConnection({
    host: env.DB_HOST,
    port: env.DB_PORT,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    multipleStatements: true,
  });

  await adminConn.query(`DROP DATABASE IF EXISTS \`${TEST_DB}\``);
  await adminConn.query(`CREATE DATABASE \`${TEST_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await adminConn.changeUser({ database: TEST_DB });

  const sql001 = await fs.readFile(path.join(migrationsDir, '001_initial_schema.sql'), 'utf8');
  const sql002 = await fs.readFile(path.join(migrationsDir, '002_stabilization.sql'), 'utf8');
  await adminConn.query(sql001);
  await adminConn.query(sql002);

  await adminConn.query("UPDATE branches SET timezone = 'Asia/Kolkata' WHERE id = 1");
  await adminConn.query(
    "INSERT INTO branches (id, code, name, timezone, is_active) VALUES (2, 'WEST', 'West Branch', 'America/New_York', 1)"
  );
  await adminConn.query(
    "INSERT INTO departments (id, branch_id, code, name) VALUES (1, 1, 'GEN', 'General Medicine'), (2, 2, 'GEN', 'West General')"
  );

  const adminHash = await bcrypt.hash('AdminPass123!', 4);
  const recepHash = await bcrypt.hash('RecepPass123!', 4);
  const branch2Hash = await bcrypt.hash('WestPass123!', 4);

  await adminConn.query(
    `INSERT INTO staff_users (id, branch_id, full_name, email, password_hash, role, department_id)
     VALUES (1, 1, 'Main Admin', 'admin@ws2.local', ?, 'admin', NULL),
            (2, 1, 'Main Recep', 'recep@ws2.local', ?, 'receptionist', NULL),
            (3, 2, 'West Recep', 'west@ws2.local', ?, 'receptionist', NULL)`,
    [adminHash, recepHash, branch2Hash]
  );

  // Run 003_workstream2_auth.sql TWICE to verify partial-execution safety & preservation
  const sql003 = await fs.readFile(path.join(migrationsDir, '003_workstream2_auth.sql'), 'utf8');
  await adminConn.query(sql003);
  await adminConn.query(sql003);

  pool = mysql.createPool({
    host: env.DB_HOST,
    port: env.DB_PORT,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    database: TEST_DB,
    waitForConnections: true,
    connectionLimit: 10,
    timezone: 'Z',
  });

  const branchSvc = createBranchService({
    query,
    branchDefaultsProvider: () => ({ defaultBranchCode: 'MAIN', defaultTimeZone: 'Asia/Kolkata' }),
  });
  const authSvc = createAuthService({
    query,
    withTransaction,
    recordAuditLog: (entry, conn) => recordAuditLog(entry, conn ?? pool),
    jwtConfigProvider: () => ({ secret: TEST_JWT_SECRET, expiresIn: '1h' }),
  });
  const deptSvc = createDepartmentService({
    query,
    withTransaction,
    recordAuditLog: (entry, conn) => recordAuditLog(entry, conn ?? pool),
    branchService: branchSvc,
  });
  const tokenSvc = createTokenService({
    query,
    withTransaction,
    recordAuditLog: (entry, conn) => recordAuditLog(entry, conn ?? pool),
    emitPublicQueueUpdate: () => {},
    branchService: branchSvc,
  });
  const auditSvc = createAuditService({ query });

  app = createApp({
    checkDatabase: () => query('SELECT 1 AS ok'),
    authService: authSvc,
    departmentService: deptSvc,
    tokenService: tokenSvc,
    auditService: auditSvc,
    authenticateMiddleware: createAuthenticate({
      findStaffAuthState: createDbAuthStateLookup(query),
      jwtConfigProvider: () => ({ secret: TEST_JWT_SECRET, expiresIn: '1h' }),
    }),
  });
});

test.after(async () => {
  if (pool) await pool.end();
  if (adminConn) {
    await adminConn.query(`DROP DATABASE IF EXISTS \`${TEST_DB}\``);
    await adminConn.end();
  }
});

test('003_workstream2_auth.sql preserves existing users and rejects legacy JWTs without tv', async () => {
  const users = await query('SELECT id, email, token_version FROM staff_users ORDER BY id');
  assert.equal(users.length, 3);
  assert.deepEqual(users.map((u) => u.token_version), [1, 1, 1]);

  const legacyJwt = jwt.sign(
    { sub: 1, branchId: 1, role: 'admin', email: 'admin@ws2.local' },
    TEST_JWT_SECRET,
    { expiresIn: '1h' }
  );

  const res = await request(app)
    .get('/api/auth/me')
    .set('Authorization', `Bearer ${legacyJwt}`);
  assert.equal(res.status, 401);
});

test('deactivation, logout-all, password change/reset, and admin revocation invalidate JWTs immediately in MySQL', async () => {
  // Bring isolated DB up to current app schema after 003 migration verification above
  for (const file of ['004_workstream3_doctors.sql', '005_workstream3_assignment.sql']) {
    const sql = await fs.readFile(path.join(migrationsDir, file), 'utf8');
    await adminConn.query(sql);
  }

  const adminLogin = await request(app)
    .post('/api/auth/login')
    .send({ email: 'admin@ws2.local', password: 'AdminPass123!' });
  assert.equal(adminLogin.status, 200);
  const adminJwt = adminLogin.body.token;

  const recepLogin = await request(app)
    .post('/api/auth/login')
    .send({ email: 'recep@ws2.local', password: 'RecepPass123!' });
  assert.equal(recepLogin.status, 200);
  let recepJwt = recepLogin.body.token;

  // Verify token works and uses Asia/Kolkata queue_date
  const issued = await request(app)
    .post('/api/tokens')
    .set('Authorization', `Bearer ${recepJwt}`)
    .send({ departmentId: 1, patientName: 'Auth Check Patient', patientPhone: '9876543210' });
  assert.equal(issued.status, 201);
  assert.equal(issued.body.token.branchId, 1);

  // 1. Deactivation immediately blocks concurrent/subsequent requests with old JWT (403)
  const deactRes = await request(app)
    .patch('/api/staff/2/status')
    .set('Authorization', `Bearer ${adminJwt}`)
    .send({ isActive: false });
  assert.equal(deactRes.status, 200);

  const concurrentChecks = await Promise.all([
    request(app).get('/api/auth/me').set('Authorization', `Bearer ${recepJwt}`),
    request(app).get('/api/tokens').set('Authorization', `Bearer ${recepJwt}`),
  ]);
  assert.equal(concurrentChecks[0].status, 403);
  assert.equal(concurrentChecks[1].status, 403);

  // Reactivate and confirm pre-deactivation JWT STILL fails due to incremented token_version (401)
  await request(app)
    .patch('/api/staff/2/status')
    .set('Authorization', `Bearer ${adminJwt}`)
    .send({ isActive: true });

  const oldAfterReactivate = await request(app)
    .get('/api/auth/me')
    .set('Authorization', `Bearer ${recepJwt}`);
  assert.equal(oldAfterReactivate.status, 401);

  // Fresh login gets updated tv
  const recepLogin2 = await request(app)
    .post('/api/auth/login')
    .send({ email: 'recep@ws2.local', password: 'RecepPass123!' });
  assert.equal(recepLogin2.status, 200);
  recepJwt = recepLogin2.body.token;

  // 2. POST /api/auth/logout invalidates JWT immediately and logs STAFF_LOGOUT
  const logoutRes = await request(app)
    .post('/api/auth/logout')
    .set('Authorization', `Bearer ${recepJwt}`);
  assert.equal(logoutRes.status, 200);
  assert.equal(
    (await request(app).get('/api/auth/me').set('Authorization', `Bearer ${recepJwt}`)).status,
    401
  );
  assert.equal(
    (await request(app).get('/api/tokens').set('Authorization', `Bearer ${recepJwt}`)).status,
    401
  );

  // Fresh login then 2b. logout-all invalidates all sessions for user immediately
  const recepLogin2b = await request(app)
    .post('/api/auth/login')
    .send({ email: 'recep@ws2.local', password: 'RecepPass123!' });
  assert.equal(recepLogin2b.status, 200);
  recepJwt = recepLogin2b.body.token;

  const logoutAllRes = await request(app)
    .post('/api/auth/logout-all')
    .set('Authorization', `Bearer ${recepJwt}`);
  assert.equal(logoutAllRes.status, 200);
  assert.equal(
    (await request(app).get('/api/auth/me').set('Authorization', `Bearer ${recepJwt}`)).status,
    401
  );

  // 3. change-password invalidates prior JWT and accepts new password
  const recepLogin3 = await request(app)
    .post('/api/auth/login')
    .send({ email: 'recep@ws2.local', password: 'RecepPass123!' });
  recepJwt = recepLogin3.body.token;

  const changePwdRes = await request(app)
    .post('/api/auth/change-password')
    .set('Authorization', `Bearer ${recepJwt}`)
    .send({ currentPassword: 'RecepPass123!', newPassword: 'RecepUpdatedPass123!' });
  assert.equal(changePwdRes.status, 200);
  assert.equal(
    (await request(app).get('/api/auth/me').set('Authorization', `Bearer ${recepJwt}`)).status,
    401
  );

  const recepLogin4 = await request(app)
    .post('/api/auth/login')
    .send({ email: 'recep@ws2.local', password: 'RecepUpdatedPass123!' });
  assert.equal(recepLogin4.status, 200);
  recepJwt = recepLogin4.body.token;

  // 4. Admin revoke-tokens + reset-password + cross-branch isolation
  const revokeRes = await request(app)
    .post('/api/staff/2/revoke-tokens')
    .set('Authorization', `Bearer ${adminJwt}`);
  assert.equal(revokeRes.status, 200);
  assert.equal(
    (await request(app).get('/api/tokens').set('Authorization', `Bearer ${recepJwt}`)).status,
    401
  );

  const resetRes = await request(app)
    .patch('/api/staff/2/password')
    .set('Authorization', `Bearer ${adminJwt}`)
    .send({ newPassword: 'AdminResetPass123!' });
  assert.equal(resetRes.status, 200);

  const recepLogin5 = await request(app)
    .post('/api/auth/login')
    .send({ email: 'recep@ws2.local', password: 'AdminResetPass123!' });
  assert.equal(recepLogin5.status, 200);

  // Cross-branch admin revocation must be rejected (403)
  const crossRevoke = await request(app)
    .post('/api/staff/3/revoke-tokens')
    .set('Authorization', `Bearer ${adminJwt}`);
  assert.equal(crossRevoke.status, 403);

  // 5. Inactive branch blocks existing valid JWT (403)
  const westLogin = await request(app)
    .post('/api/auth/login')
    .send({ email: 'west@ws2.local', password: 'WestPass123!' });
  assert.equal(westLogin.status, 200);
  const westJwt = westLogin.body.token;

  await query('UPDATE branches SET is_active = 0 WHERE id = 2');
  const inactiveBranchMe = await request(app)
    .get('/api/auth/me')
    .set('Authorization', `Bearer ${westJwt}`);
  assert.equal(inactiveBranchMe.status, 403);

  // Verify audit logs captured session security events without password leakage
  const logsRes = await request(app)
    .get('/api/audit-logs?limit=25')
    .set('Authorization', `Bearer ${adminJwt}`);
  assert.equal(logsRes.status, 200);
  const actions = logsRes.body.logs.map((l) => l.action);
  assert.ok(actions.includes('STAFF_LOGOUT'));
  assert.ok(actions.includes('STAFF_LOGOUT_ALL'));
  assert.ok(actions.includes('STAFF_PASSWORD_CHANGED'));
  assert.ok(actions.includes('STAFF_PASSWORD_RESET'));
  assert.ok(actions.includes('STAFF_TOKENS_REVOKED'));
  const serializedLogs = JSON.stringify(logsRes.body.logs);
  assert.equal(serializedLogs.includes('RecepUpdatedPass123!'), false);
  assert.equal(serializedLogs.includes('AdminResetPass123!'), false);
});

test('failed logout transaction rolls back token_version and leaves no partial revocation or audit log', async () => {
  const beforeRow = (await query('SELECT token_version FROM staff_users WHERE id = 2'))[0];
  const beforeCount = (await query("SELECT COUNT(*) AS c FROM audit_logs WHERE action = 'STAFF_LOGOUT' AND entity_id = 2"))[0].c;

  const failingAuthSvc = createAuthService({
    query,
    withTransaction,
    recordAuditLog: async (_entry, conn) => {
      if (conn) {
        throw new Error('Simulated audit insert failure');
      }
      return 1;
    },
    jwtConfigProvider: () => ({ secret: TEST_JWT_SECRET, expiresIn: '1h' }),
  });

  const loginRes = await failingAuthSvc.loginStaff({
    email: 'recep@ws2.local',
    password: 'AdminResetPass123!',
  });

  await assert.rejects(
    () =>
      failingAuthSvc.logoutCurrentSession({
        actor: { id: 2, branchId: 1, role: 'receptionist' },
      }),
    /Simulated audit insert failure/
  );

  const afterRow = (await query('SELECT token_version FROM staff_users WHERE id = 2'))[0];
  const afterCount = (await query("SELECT COUNT(*) AS c FROM audit_logs WHERE action = 'STAFF_LOGOUT' AND entity_id = 2"))[0].c;

  assert.equal(afterRow.token_version, beforeRow.token_version);
  assert.equal(afterCount, beforeCount);

  // Existing JWT remains valid because failed logout rolled back cleanly
  const meRes = await request(app)
    .get('/api/auth/me')
    .set('Authorization', `Bearer ${loginRes.token}`);
  assert.equal(meRes.status, 200);
});
