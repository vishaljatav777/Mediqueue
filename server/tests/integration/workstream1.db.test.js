import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import mysql from 'mysql2/promise';
import { fileURLToPath } from 'node:url';
import { loadEnv } from '../../src/config/env.js';
import { createBranchService } from '../../src/services/branch.service.js';
import { createTokenService } from '../../src/services/token.service.js';
import { recordAuditLog } from '../../src/services/audit.service.js';
import { ForbiddenError, NotFoundError } from '../../src/utils/errors.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, '../../migrations');
const TEST_DB = 'mediqueue_ws1_test';

let adminConn = null;
let pool = null;

async function query(sql, params = []) {
  const [rows] = await pool.execute(sql, params);
  return rows;
}

async function withTransaction(work) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const res = await work(connection);
    await connection.commit();
    return res;
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

test.before(async () => {
  const env = loadEnv();
  assert.notEqual(env.DB_NAME, TEST_DB, 'Isolated test database must never equal configured DB_NAME');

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
  await adminConn.query(sql001);

  // Seed representative pre-002 records
  await adminConn.query(
    `INSERT INTO departments (id, code, name) VALUES (1, 'GEN', 'General Medicine'), (2, 'CARD', 'Cardiology')`
  );
  await adminConn.query(
    `INSERT INTO staff_users (id, full_name, email, password_hash, role, department_id)
     VALUES (1, 'Admin User', 'admin@test.local', '$2a$10$hash', 'admin', NULL),
            (2, 'Desk User', 'desk@test.local', '$2a$10$hash', 'receptionist', NULL)`
  );
  await adminConn.query(
    `INSERT INTO queue_counters (department_id, queue_date, last_seq) VALUES (1, '2026-12-10', 2)`
  );
  await adminConn.query(
    `INSERT INTO tokens (id, department_id, queue_date, sequence_number, token_number, patient_name, patient_phone, priority, status, created_by)
     VALUES (1, 1, '2026-12-10', 1, 'GEN-001', 'Legacy Patient A', '9876543210', 'normal', 'completed', 2),
            (2, 1, '2026-12-10', 2, 'GEN-002', 'Legacy Patient B', '9876543211', 'priority', 'waiting', 2)`
  );
  await adminConn.query(
    `INSERT INTO audit_logs (actor_user_id, actor_role, action, entity_type, entity_id)
     VALUES (2, 'receptionist', 'TOKEN_ISSUED', 'token', 1)`
  );

  // Run 002_stabilization.sql TWICE to verify partial-execution safety and idempotency
  const sql002 = await fs.readFile(path.join(migrationsDir, '002_stabilization.sql'), 'utf8');
  await adminConn.query(sql002);
  await adminConn.query(sql002);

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
});

test.after(async () => {
  if (pool) await pool.end();
  if (adminConn) {
    await adminConn.query(`DROP DATABASE IF EXISTS \`${TEST_DB}\``);
    await adminConn.end();
  }
});

test('002_stabilization.sql preserves all pre-existing records in Branch 1 and enforces composite FK', async () => {
  const branches = await query('SELECT id, code, timezone FROM branches');
  assert.equal(branches.length, 1);
  assert.equal(branches[0].id, 1);
  assert.equal(branches[0].code, 'MAIN');

  const tokens = await query('SELECT id, branch_id, token_number, patient_name, status FROM tokens ORDER BY id');
  assert.equal(tokens.length, 2);
  assert.equal(tokens[0].branch_id, 1);
  assert.equal(tokens[0].token_number, 'GEN-001');
  assert.equal(tokens[1].token_number, 'GEN-002');
  assert.equal(tokens[1].patient_name, 'Legacy Patient B');

  const auditRows = await query('SELECT branch_id FROM audit_logs');
  assert.equal(auditRows[0].branch_id, 1);

  // Composite FK must reject a token claiming Branch 2 with Branch 1 department_id = 1
  await query("INSERT INTO branches (id, code, name, timezone) VALUES (2, 'WEST', 'West Branch', 'America/New_York')");
  await assert.rejects(() =>
    query(
      `INSERT INTO tokens (branch_id, department_id, queue_date, sequence_number, token_number, patient_name, patient_phone)
       VALUES (2, 1, '2026-12-11', 1, 'GEN-001', 'Bad Cross', '9999999999')`
    )
  );
});

test('multi-branch token uniqueness, branch isolation, local midnight reset, and concurrency work on real MySQL', async () => {
  // Bring isolated DB up to current app schema after 002 migration verification above
  for (const file of ['003_workstream2_auth.sql', '004_workstream3_doctors.sql', '005_workstream3_assignment.sql']) {
    const sql = await fs.readFile(path.join(migrationsDir, file), 'utf8');
    await adminConn.query(sql);
  }

  await query("UPDATE branches SET timezone = 'Asia/Kolkata' WHERE id = 1");
  await query("INSERT INTO departments (id, branch_id, code, name) VALUES (3, 2, 'GEN', 'West General')");

  let currentNow = new Date('2026-12-11T18:29:50.000Z'); // 23:59:50 IST on 2026-12-11
  const branchSvc = createBranchService({
    query,
    branchDefaultsProvider: () => ({ defaultBranchCode: 'MAIN', defaultTimeZone: 'Asia/Kolkata' }),
  });

  const tokenSvc = createTokenService({
    query,
    withTransaction,
    recordAuditLog: (entry, conn) => recordAuditLog(entry, conn),
    emitPublicQueueUpdate: () => {},
    nowProvider: () => currentNow,
    branchService: branchSvc,
  });

  // 10 concurrent token issuances before IST midnight
  const batch = await Promise.all(
    Array.from({ length: 10 }, (_, idx) =>
      tokenSvc.issueToken({
        departmentId: 1,
        patientName: `Concurrent ${idx + 1}`,
        patientPhone: `90000000${String(idx).padStart(2, '0')}`,
        actor: { id: 2, branchId: 1, role: 'receptionist' },
      })
    )
  );
  const seqs = batch.map((t) => t.sequenceNumber).sort((a, b) => a - b);
  assert.deepEqual(seqs, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(batch[0].queueDate, '2026-12-11');

  // Local midnight rollover (00:00:10 IST on 2026-12-12) resets sequence to 1
  currentNow = new Date('2026-12-11T18:30:10.000Z');
  const nextDayToken = await tokenSvc.issueToken({
    departmentId: 1,
    patientName: 'Midnight Patient',
    patientPhone: '9000000099',
    actor: { id: 2, branchId: 1, role: 'receptionist' },
  });
  assert.equal(nextDayToken.sequenceNumber, 1);
  assert.equal(nextDayToken.tokenNumber, 'GEN-001');
  assert.equal(nextDayToken.queueDate, '2026-12-12');

  // Across UTC midnight (05:29 vs 05:30 IST on 2026-12-12), sequence must NOT reset
  currentNow = new Date('2026-12-12T00:00:05.000Z');
  const postUtcMidnightToken = await tokenSvc.issueToken({
    departmentId: 1,
    patientName: 'Morning IST Patient',
    patientPhone: '9000000100',
    actor: { id: 2, branchId: 1, role: 'receptionist' },
  });
  assert.equal(postUtcMidnightToken.sequenceNumber, 2);
  assert.equal(postUtcMidnightToken.tokenNumber, 'GEN-002');
  assert.equal(postUtcMidnightToken.queueDate, '2026-12-12');

  // Branch 2 can issue its own GEN-001 on the same local date without collision
  const branch2Token = await tokenSvc.issueToken({
    departmentId: 3,
    patientName: 'West Patient',
    patientPhone: '9000000200',
    actor: { id: 2, branchId: 2, role: 'receptionist' },
  });
  assert.equal(branch2Token.tokenNumber, 'GEN-001');
  assert.equal(branch2Token.branchId, 2);

  // Cross-branch isolation checks
  await assert.rejects(
    () =>
      tokenSvc.issueToken({
        departmentId: 3,
        patientName: 'Blocked',
        patientPhone: '9000000201',
        actor: { id: 2, branchId: 1, role: 'receptionist' },
      }),
    ForbiddenError
  );

  await assert.rejects(
    () =>
      tokenSvc.updateTokenStatus({
        tokenId: branch2Token.id,
        status: 'cancelled',
        actor: { id: 2, branchId: 1, role: 'receptionist' },
      }),
    ForbiddenError
  );

  // Public tracking strictly respects branchCode
  const trackedBranch1 = await tokenSvc.trackPublicToken({
    branchCode: 'MAIN',
    tokenNumber: 'GEN-001',
  });
  assert.equal(trackedBranch1.token.branchId, 1);

  await assert.rejects(
    () => tokenSvc.trackPublicToken({ branchCode: 'INVALID', tokenNumber: 'GEN-001' }),
    NotFoundError
  );
});

test('transaction rollback reverts queue_counters and leaves no orphaned token on failure', async () => {
  const beforeCounter = await query(
    "SELECT last_seq FROM queue_counters WHERE department_id = 1 AND queue_date = '2026-12-12'"
  );
  const initialSeq = beforeCounter[0].last_seq;

  const failingSvc = createTokenService({
    query,
    withTransaction,
    recordAuditLog: async () => {
      throw new Error('Simulated audit failure inside tx');
    },
    emitPublicQueueUpdate: () => {
      throw new Error('Must not emit on rollback');
    },
    nowProvider: () => new Date('2026-12-12T01:00:00.000Z'),
  });

  await assert.rejects(
    () =>
      failingSvc.issueToken({
        departmentId: 1,
        patientName: 'Rollback Patient',
        patientPhone: '9000000300',
        actor: { id: 2, branchId: 1, role: 'receptionist' },
      }),
    /Simulated audit failure/
  );

  const afterCounter = await query(
    "SELECT last_seq FROM queue_counters WHERE department_id = 1 AND queue_date = '2026-12-12'"
  );
  assert.equal(afterCounter[0].last_seq, initialSeq);

  const orphaned = await query("SELECT id FROM tokens WHERE patient_name = 'Rollback Patient'");
  assert.equal(orphaned.length, 0);
});
