import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import mysql from 'mysql2/promise';
import request from 'supertest';
import { fileURLToPath } from 'node:url';
import { createApp } from '../../src/app.js';
import { loadEnv } from '../../src/config/env.js';
import { createAuthService } from '../../src/services/auth.service.js';
import { createBranchService } from '../../src/services/branch.service.js';
import { createDepartmentService } from '../../src/services/department.service.js';
import { createDoctorService } from '../../src/services/doctor.service.js';
import { createTokenService } from '../../src/services/token.service.js';
import { recordAuditLog } from '../../src/services/audit.service.js';
import { createSocketAuthMiddleware } from '../../src/socket/index.js';
import { sanitizePublicQueuePayload } from '../../src/socket/sanitizer.js';
import { ConflictError, ForbiddenError, ValidationError } from '../../src/utils/errors.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, '../../migrations');
const TEST_DB = 'mediqueue_ws3_m3b_test';
const TEST_JWT_SECRET = 'mediqueue-ws3-m3b-integration-secret-at-least-32-chars';

let adminConn = null;
let pool = null;

async function query(sql, params = []) {
  const [rows] = await pool.execute(sql, params);
  return rows;
}

async function withTransaction(work, maxDeadlockRetries = 3) {
  let attempt = 0;
  while (true) {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const result = await work(connection);
      await connection.commit();
      return result;
    } catch (err) {
      await connection.rollback();
      const isDeadlock = err?.code === 'ER_LOCK_DEADLOCK' || err?.errno === 1213;
      if (isDeadlock && attempt < maxDeadlockRetries) {
        attempt += 1;
        await new Promise((resolve) => setTimeout(resolve, 15 + Math.floor(Math.random() * 25)));
        continue;
      }
      throw err;
    } finally {
      connection.release();
    }
  }
}

function buildServices(state = {}) {
  const emittedPublic = state.emittedPublic ?? [];
  const emittedStaff = state.emittedStaff ?? [];
  const nowProvider = () => state.now ?? new Date('2026-12-18T10:00:00.000Z');
  const writeAudit = (entry, conn) =>
    conn
      ? recordAuditLog(entry, conn)
      : recordAuditLog(entry, { execute: async (sql, params) => [await query(sql, params)] });

  const emitPublicQueueUpdate = (eventName, payload) => {
    emittedPublic.push({
      eventName,
      payload: sanitizePublicQueuePayload({ ...payload, eventType: eventName }),
    });
  };
  const emitStaffBranchAlert = (eventName, payload) => {
    emittedStaff.push({ eventName, payload });
  };

  const branchService = createBranchService({
    query,
    branchDefaultsProvider: () => ({ defaultBranchCode: 'MAIN', defaultTimeZone: 'Asia/Kolkata' }),
  });

  const doctorService = createDoctorService({
    query,
    withTransaction,
    recordAuditLog: writeAudit,
    emitPublicQueueUpdate,
    emitStaffBranchAlert,
    nowProvider,
  });

  const authService = createAuthService({
    query,
    withTransaction,
    recordAuditLog: writeAudit,
    emitPublicQueueUpdate,
    emitStaffBranchAlert,
    jwtConfigProvider: () => ({ secret: TEST_JWT_SECRET, expiresIn: '8h' }),
    nowProvider,
  });

  const departmentService = createDepartmentService({
    query,
    withTransaction,
    recordAuditLog: writeAudit,
    branchService,
  });

  const tokenService = createTokenService({
    query,
    withTransaction,
    recordAuditLog: writeAudit,
    emitPublicQueueUpdate,
    resolveDoctorAccount: doctorService.resolveDoctorAccount,
    branchService,
    nowProvider,
  });

  return {
    branchService,
    doctorService,
    authService,
    departmentService,
    tokenService,
    emittedPublic,
    emittedStaff,
  };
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

  for (const file of [
    '001_initial_schema.sql',
    '002_stabilization.sql',
    '003_workstream2_auth.sql',
    '004_workstream3_doctors.sql',
  ]) {
    const sql = await fs.readFile(path.join(migrationsDir, file), 'utf8');
    await adminConn.query(sql);
  }

  // Seed legacy pre-005 data on branches, departments, staff_users, doctor_profiles, and tokens
  await adminConn.query("UPDATE branches SET timezone = 'Asia/Kolkata' WHERE id = 1");
  await adminConn.query(
    "INSERT INTO branches (id, code, name, timezone, is_active) VALUES (2, 'WEST', 'West Branch', 'Asia/Kolkata', 1)"
  );
  await adminConn.query(
    `INSERT INTO departments (id, branch_id, code, name, assignment_mode, is_active) VALUES
      (1, 1, 'GEN', 'General Medicine', 'single_doctor', 1),
      (2, 1, 'CARD', 'Cardiology', 'multi_doctor', 1),
      (3, 2, 'WGEN', 'West General', 'single_doctor', 1)`
  );

  const pwHash = await bcrypt.hash('Password123!', 4);
  await adminConn.query(
    `INSERT INTO staff_users (id, branch_id, full_name, email, password_hash, role, department_id, is_active, token_version) VALUES
      (1, 1, 'Main Admin', 'admin@m3b.local', ?, 'admin', NULL, 1, 1),
      (2, 1, 'Main Reception', 'recep@m3b.local', ?, 'receptionist', NULL, 1, 1),
      (10, 1, 'Dr. Card One', 'doc1@m3b.local', ?, 'doctor', 2, 1, 1),
      (11, 1, 'Dr. Card Two', 'doc2@m3b.local', ?, 'doctor', 2, 1, 1),
      (12, 1, 'Dr. Card Three', 'doc3@m3b.local', ?, 'doctor', 2, 1, 1),
      (13, 1, 'Dr. Gen Solo', 'docgen@m3b.local', ?, 'doctor', 1, 1, 1),
      (20, 2, 'West Doctor', 'westdoc@m3b.local', ?, 'doctor', 3, 1, 1),
      (21, 2, 'West Recep', 'westrecep@m3b.local', ?, 'receptionist', NULL, 1, 1)`,
    [pwHash, pwHash, pwHash, pwHash, pwHash, pwHash, pwHash, pwHash]
  );

  // Deliberately offset doctor_profiles.id values from staff_users.id (101..105 vs 10..20)
  await adminConn.query(
    `INSERT INTO doctor_profiles (id, staff_user_id, branch_id, department_id, availability_status, is_accepting_walk_ins, is_active) VALUES
      (101, 10, 1, 2, 'available', 1, 1),
      (102, 11, 1, 2, 'available', 1, 1),
      (103, 12, 1, 2, 'busy', 1, 1),
      (104, 13, 1, 1, 'off_duty', 1, 1),
      (105, 20, 2, 3, 'available', 1, 1)`
  );

  await adminConn.query(
    `INSERT INTO queue_counters (branch_id, department_id, queue_date, last_seq) VALUES
      (1, 2, '2026-12-18', 2)`
  );
  await adminConn.query(
    `INSERT INTO tokens (
       id, branch_id, department_id, queue_date, sequence_number, token_number,
       patient_name, patient_phone, priority, status, assigned_doctor_id, created_by
     ) VALUES
       (1, 1, 2, '2026-12-18', 1, 'CARD-001', 'Legacy Assigned', '9876543210', 'normal', 'waiting', 101, 2),
       (2, 1, 2, '2026-12-18', 2, 'CARD-002', 'Legacy Unassigned', '9876543211', 'normal', 'completed', NULL, 2)`
  );

  // Run migration 005 TWICE to confirm idempotency and backfill safety
  const sql005 = await fs.readFile(path.join(migrationsDir, '005_workstream3_assignment.sql'), 'utf8');
  await adminConn.query(sql005);
  await adminConn.query(sql005);

  pool = mysql.createPool({
    host: env.DB_HOST,
    port: env.DB_PORT,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    database: TEST_DB,
    waitForConnections: true,
    connectionLimit: 12,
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

test('005_workstream3_assignment.sql preserves legacy tokens, backfills assignment_source safely, and enforces composite + RESTRICT foreign keys', async () => {
  const tokenCols = await query(
    `SELECT COLUMN_NAME, IS_NULLABLE, COLUMN_DEFAULT
       FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'tokens'
        AND COLUMN_NAME IN ('preferred_doctor_id', 'assignment_source')
      ORDER BY COLUMN_NAME`,
    [TEST_DB]
  );
  assert.deepEqual(
    tokenCols.map((c) => c.COLUMN_NAME),
    ['assignment_source', 'preferred_doctor_id']
  );

  const ledgerTable = await query(
    `SELECT TABLE_NAME
       FROM INFORMATION_SCHEMA.TABLES
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'token_reassignments'`,
    [TEST_DB]
  );
  assert.equal(ledgerTable.length, 1);

  const legacyRows = await query(
    'SELECT id, assigned_doctor_id, preferred_doctor_id, assignment_source FROM tokens WHERE id IN (1, 2) ORDER BY id'
  );
  assert.equal(legacyRows[0].assigned_doctor_id, 101);
  assert.equal(legacyRows[0].preferred_doctor_id, null);
  assert.equal(legacyRows[0].assignment_source, 'manual');
  assert.equal(legacyRows[1].assigned_doctor_id, null);
  assert.equal(legacyRows[1].assignment_source, 'unassigned');

  // Composite FK prevents cross-department or cross-branch preferred_doctor_id on tokens
  await assert.rejects(() =>
    query(
      `INSERT INTO tokens (
         branch_id, department_id, queue_date, sequence_number, token_number,
         patient_name, patient_phone, preferred_doctor_id, created_by
       ) VALUES (1, 2, '2026-12-18', 99, 'CARD-099', 'Bad Pref', '9876543299', 105, 2)`
    )
  );

  // Ledger FKs enforce composite branch/department matching and retention-safe ON DELETE RESTRICT
  const ledgerFks = await query(
    `SELECT CONSTRAINT_NAME, DELETE_RULE
       FROM INFORMATION_SCHEMA.REFERENTIAL_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME = 'token_reassignments'`,
    [TEST_DB]
  );
  assert.ok(ledgerFks.length >= 5);
  for (const fk of ledgerFks) {
    assert.equal(fk.DELETE_RULE, 'RESTRICT', `${fk.CONSTRAINT_NAME} must use RESTRICT`);
  }
});

test('issueToken enforces preferred/manual policy, least-loaded concurrent multi-doctor auto-assignment, and single-doctor unassigned fallback', async () => {
  const { doctorService, tokenService } = buildServices();

  // Disable walk-ins on Dr. 102 temporarily -> both preferred and manual override must be rejected
  await doctorService.updateDoctorAvailability({
    targetDoctorProfileId: 102,
    availabilityStatus: 'available',
    isAcceptingWalkIns: false,
    actor: { id: 1, branchId: 1, role: 'admin' },
  });

  await assert.rejects(
    () =>
      tokenService.issueToken({
        departmentId: 2,
        patientName: 'Walkin Disabled Pref',
        patientPhone: '9000000001',
        preferredDoctorId: 102,
        actor: { id: 2, branchId: 1, role: 'receptionist' },
      }),
    ConflictError
  );

  await assert.rejects(
    () =>
      tokenService.issueToken({
        departmentId: 2,
        patientName: 'Walkin Disabled Manual',
        patientPhone: '9000000002',
        assignedDoctorId: 102,
        actor: { id: 2, branchId: 1, role: 'receptionist' },
      }),
    ConflictError
  );

  // Re-enable walk-ins on Dr. 102
  await doctorService.updateDoctorAvailability({
    targetDoctorProfileId: 102,
    availabilityStatus: 'available',
    isAcceptingWalkIns: true,
    actor: { id: 1, branchId: 1, role: 'admin' },
  });

  // Explicit preferred/manual permits 'busy' doctor (Dr. 103) and preserves preferred_doctor_id on override
  const overridden = await tokenService.issueToken({
    departmentId: 2,
    patientName: 'Override Patient',
    patientPhone: '9000000003',
    preferredDoctorId: 101,
    assignedDoctorId: 103,
    actor: { id: 2, branchId: 1, role: 'receptionist' },
  });
  assert.equal(overridden.preferredDoctorId, 101);
  assert.equal(overridden.assignedDoctorId, 103);
  assert.equal(overridden.assignmentSource, 'manual');

  // Right now active waiting counts on 2026-12-18 in CARD: 101 -> 1 (legacy CARD-001), 102 -> 0, 103 -> 1 (busy, ineligible for auto)
  // Run 5 concurrent auto-assigned walk-ins: 102 should absorb 1st, then balanced cleanly between 101 & 102 (ending with 3 on each!), 0 auto assigned to busy 103
  const concurrentBatch = await Promise.all(
    Array.from({ length: 5 }, (_, idx) =>
      tokenService.issueToken({
        departmentId: 2,
        patientName: `Auto Patient ${idx + 1}`,
        patientPhone: `900000001${idx}`,
        actor: { id: 2, branchId: 1, role: 'receptionist' },
      })
    )
  );

  const uniqueNumbers = new Set(concurrentBatch.map((t) => t.tokenNumber));
  assert.equal(uniqueNumbers.size, 5);
  assert.ok(concurrentBatch.every((t) => t.assignmentSource === 'auto'));
  assert.ok(concurrentBatch.every((t) => t.assignedDoctorId === 101 || t.assignedDoctorId === 102));

  const countsAfterBatch = await query(
    `SELECT assigned_doctor_id, COUNT(*) AS cnt
       FROM tokens
      WHERE branch_id = 1 AND department_id = 2 AND queue_date = '2026-12-18'
        AND status IN ('waiting', 'called', 'in_consultation')
      GROUP BY assigned_doctor_id
      ORDER BY assigned_doctor_id`
  );
  assert.deepEqual(
    countsAfterBatch.map((r) => [r.assigned_doctor_id, Number(r.cnt)]),
    [
      [101, 3],
      [102, 3],
      [103, 1],
    ]
  );

  // Single-doctor GEN (dept 1) has Dr. 104 currently off_duty -> fallback to unassigned
  const genUnassigned = await tokenService.issueToken({
    departmentId: 1,
    patientName: 'Solo Dept Walkin',
    patientPhone: '9000000020',
    actor: { id: 2, branchId: 1, role: 'receptionist' },
  });
  assert.equal(genUnassigned.assignedDoctorId, null);
  assert.equal(genUnassigned.assignmentSource, 'unassigned');
});

test('multi-doctor call-next isolation, role state restrictions, unavailability flagging, reassignment ledger, retention FKs, and cross-branch safety', async () => {
  const { authService, doctorService, tokenService, emittedPublic, emittedStaff } = buildServices();

  // Busy Dr. 103 cannot use call-next
  await assert.rejects(
    () =>
      tokenService.callNextToken({
        departmentId: 2,
        actor: { id: 12, branchId: 1, role: 'doctor', departmentId: 2 },
      }),
    ConflictError
  );

  // Receptionist calling next in multi-doctor without doctorId rejected
  await assert.rejects(
    () =>
      tokenService.callNextToken({
        departmentId: 2,
        actor: { id: 2, branchId: 1, role: 'receptionist' },
      }),
    ValidationError
  );

  // Parallel callNextToken by Dr. 101 (staff 10) and Dr. 102 (staff 11) each calls only their own queue
  const [called101, called102] = await Promise.all([
    tokenService.callNextToken({
      departmentId: 2,
      actor: { id: 10, branchId: 1, role: 'doctor', departmentId: 2 },
    }),
    tokenService.callNextToken({
      departmentId: 2,
      actor: { id: 11, branchId: 1, role: 'doctor', departmentId: 2 },
    }),
  ]);
  assert.equal(called101.assignedDoctorId, 101);
  assert.equal(called102.assignedDoctorId, 102);

  // Receptionist receives 403 on clinical progression (in_consultation / completed)
  await assert.rejects(
    () =>
      tokenService.updateTokenStatus({
        tokenId: called101.id,
        status: 'in_consultation',
        actor: { id: 2, branchId: 1, role: 'receptionist' },
      }),
    ForbiddenError
  );

  // Dr. 102 cannot progress Dr. 101's token
  await assert.rejects(
    () =>
      tokenService.updateTokenStatus({
        tokenId: called101.id,
        status: 'in_consultation',
        actor: { id: 11, branchId: 1, role: 'doctor', departmentId: 2 },
      }),
    ForbiddenError
  );

  // Dr. 101 cannot claim West branch (cross-branch)
  await assert.rejects(
    () =>
      tokenService.reassignToken({
        tokenId: called101.id,
        toDoctorId: 105,
        reason: 'Cross branch attempt',
        actor: { id: 21, branchId: 2, role: 'receptionist' },
      }),
    ForbiddenError
  );

  // Dr. 101 becomes unavailable -> called101 (and remaining 101 tokens) keep assigned_doctor_id = 101 and get flagged
  emittedPublic.length = 0;
  emittedStaff.length = 0;
  const availChange = await doctorService.updateDoctorAvailability({
    availabilityStatus: 'unavailable',
    reason: 'Attending OT',
    actor: { id: 10, branchId: 1, role: 'doctor' },
  });
  assert.ok(availChange.flaggedTokensCount >= 1);
  assert.ok(emittedStaff.some((e) => e.eventName === 'staff:reassignment_required' && e.payload.branchId === 1));
  const flaggedEmit = emittedPublic.find(
    (e) => e.eventName === 'queue:token_updated' && e.payload.token?.id === called101.id
  );
  assert.equal(flaggedEmit.payload.token.reassignmentRequired, true);
  assert.equal('reassignment_reason' in flaggedEmit.payload.token, false);
  assert.equal('patient_phone' in flaggedEmit.payload.token, false);

  // Admin/doctor cannot move flagged called101 into consultation until reassigned
  await assert.rejects(
    () =>
      tokenService.updateTokenStatus({
        tokenId: called101.id,
        status: 'in_consultation',
        actor: { id: 1, branchId: 1, role: 'admin' },
      }),
    ConflictError
  );

  // Reassign called101 (originally assigned to 101; let's verify override preferred preservation too on CARD override or set pref)
  // First set preferred_doctor_id = 101 on called101? Even simpler: create a preferred-101 token while 101 was available -> use token CARD-003 (overridden: pref 101, assigned 103) or reassign called101 to 103 (busy is permitted!)
  const reassigned = await tokenService.reassignToken({
    tokenId: called101.id,
    toDoctorId: 103,
    reason: 'Dr. Card One went to OT',
    actor: { id: 2, branchId: 1, role: 'receptionist' },
  });
  assert.equal(reassigned.token.status, 'waiting');
  assert.equal(reassigned.token.assignedDoctorId, 103);
  assert.equal(reassigned.token.reassignmentRequired, false);
  assert.equal(reassigned.reassignment.fromDoctorId, 101);
  assert.equal(reassigned.reassignment.toDoctorId, 103);
  assert.equal(reassigned.reassignment.reason, 'Dr. Card One went to OT');

  // Reassignment ledger must be queryable by Dr. 103 and receptionists, and hard DELETE on referenced rows must be blocked by RESTRICT
  const history = await tokenService.listTokenReassignments({
    tokenId: called101.id,
    actor: { id: 12, branchId: 1, role: 'doctor', departmentId: 2 },
  });
  assert.equal(history.length, 1);
  assert.equal(history[0].toDoctorId, 103);

  await assert.rejects(() => query('DELETE FROM tokens WHERE id = ?', [called101.id]));
  await assert.rejects(() => query('DELETE FROM doctor_profiles WHERE id = 103'));
  await assert.rejects(() => query('DELETE FROM staff_users WHERE id = 2'));

  // Test HTTP + Socket /staff middleware against live MySQL findStaffAuthState
  const findStaffAuthState = async (staffUserId) => {
    const rows = await query(
      `SELECT su.id, su.branch_id, su.role, su.department_id, su.email, su.full_name,
              su.is_active, su.token_version, COALESCE(b.is_active, 1) AS branch_is_active
         FROM staff_users su
         LEFT JOIN branches b ON b.id = su.branch_id
        WHERE su.id = ?
        LIMIT 1`,
      [staffUserId]
    );
    if (rows.length === 0) return null;
    const r = rows[0];
    return {
      id: r.id,
      branchId: r.branch_id ?? 1,
      role: r.role,
      departmentId: r.department_id ?? null,
      email: r.email,
      fullName: r.full_name,
      isActive: Boolean(r.is_active),
      tokenVersion: Number(r.token_version ?? 1),
      branchIsActive: Boolean(r.branch_is_active),
    };
  };

  const recepJwt = jwt.sign(
    { sub: 2, tv: 1, branchId: 1, role: 'receptionist', departmentId: null },
    TEST_JWT_SECRET,
    { expiresIn: '1h' }
  );

  const socketMiddleware = createSocketAuthMiddleware({
    findStaffAuthState,
    jwtConfigProvider: () => ({ secret: TEST_JWT_SECRET }),
  });

  const okSocket = { handshake: { auth: { token: recepJwt } }, data: {} };
  await new Promise((resolve) => {
    socketMiddleware(okSocket, (err) => {
      assert.equal(err, undefined);
      assert.equal(okSocket.data.user.branchId, 1);
      resolve();
    });
  });

  // Logout-all revokes token_version in MySQL -> socket handshake with old JWT fails
  await authService.logoutAllSessions({ actor: { id: 2, branchId: 1, role: 'receptionist' } });
  await new Promise((resolve) => {
    socketMiddleware({ handshake: { auth: { token: recepJwt } }, data: {} }, (err) => {
      assert.match(err.message, /revoked/i);
      resolve();
    });
  });

  // HTTP PATCH /api/tokens/:id/status bypass rejected with 400 and reassignment requires admin/receptionist
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  const app = createApp({
    findStaffAuthState,
    tokenService,
  });
  const docJwt = jwt.sign(
    { sub: 12, tv: 1, branchId: 1, role: 'doctor', departmentId: 2 },
    TEST_JWT_SECRET,
    { expiresIn: '1h' }
  );
  const server = http.createServer(app);
  const bypassRes = await request(server)
    .patch(`/api/tokens/${called101.id}/status`)
    .set('Authorization', `Bearer ${docJwt}`)
    .send({ status: 'in_consultation', assignedDoctorId: 102 });
  assert.equal(bypassRes.status, 400);
});
