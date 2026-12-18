import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import mysql from 'mysql2/promise';
import { fileURLToPath } from 'node:url';
import { loadEnv } from '../../src/config/env.js';
import { createAuthService } from '../../src/services/auth.service.js';
import { createBranchService } from '../../src/services/branch.service.js';
import { createDepartmentService } from '../../src/services/department.service.js';
import { createDoctorService } from '../../src/services/doctor.service.js';
import { createTokenService } from '../../src/services/token.service.js';
import { recordAuditLog } from '../../src/services/audit.service.js';
import { ConflictError, ForbiddenError } from '../../src/utils/errors.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, '../../migrations');
const TEST_DB = 'mediqueue_ws3_m3a_test';
const CRASH_DB_A = 'mediqueue_ws3_m3a_crash_a';
const CRASH_DB_B = 'mediqueue_ws3_m3a_crash_b';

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

async function seedPre004CollidingDatabase(conn, dbName, env) {
  assert.notEqual(env.DB_NAME, dbName, 'Isolated test database must never equal configured DB_NAME');
  await conn.query(`DROP DATABASE IF EXISTS \`${dbName}\``);
  await conn.query(`CREATE DATABASE \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await conn.changeUser({ database: dbName });

  for (const file of ['001_initial_schema.sql', '002_stabilization.sql', '003_workstream2_auth.sql']) {
    const sql = await fs.readFile(path.join(migrationsDir, file), 'utf8');
    await conn.query(sql);
  }

  const adminHash = await bcrypt.hash('AdminPass123!', 4);
  await conn.query(
    `INSERT INTO departments (id, branch_id, code, name, is_active)
     VALUES (1, 1, 'GEN', 'General Medicine', 1),
            (2, 1, 'CARD', 'Cardiology', 1)`
  );
  // Deliberately colliding IDs:
  // Beta has staff_users.id = 2 -> backfill gives doctor_profiles.id = 1
  // Alpha has staff_users.id = 10 -> backfill gives doctor_profiles.id = 2 (collides with Beta's legacy staff_users.id = 2!)
  await conn.query(
    `INSERT INTO staff_users (id, branch_id, full_name, email, password_hash, role, department_id, is_active, token_version)
     VALUES (1, 1, 'Admin User', 'admin@test.local', ?, 'admin', NULL, 1, 1),
            (2, 1, 'Dr. Beta Legacy', 'beta@test.local', ?, 'doctor', 1, 1, 1),
            (10, 1, 'Dr. Alpha Legacy', 'alpha@test.local', ?, 'doctor', 1, 1, 1)`,
    [adminHash, adminHash, adminHash]
  );
  await conn.query(
    `INSERT INTO queue_counters (branch_id, department_id, queue_date, last_seq)
     VALUES (1, 1, '2026-12-16', 3)`
  );
  await conn.query(
    `INSERT INTO tokens (
       id, branch_id, department_id, queue_date, sequence_number, token_number,
       patient_name, patient_phone, priority, status, assigned_doctor_id, created_by
     ) VALUES
       (1, 1, 1, '2026-12-16', 1, 'GEN-001', 'Legacy Patient 1', '9876543210', 'normal', 'waiting', 10, 1),
       (2, 1, 1, '2026-12-16', 2, 'GEN-002', 'Legacy Patient 2', '9876543211', 'priority', 'called', 2, 1),
       (3, 1, 1, '2026-12-16', 3, 'GEN-003', 'Legacy Patient 3', '9876543212', 'normal', 'completed', 10, 1)`
  );
  await conn.query(
    `INSERT INTO audit_logs (branch_id, actor_user_id, actor_role, action, entity_type, entity_id)
     VALUES (1, 1, 'admin', 'TOKEN_ISSUED', 'token', 1)`
  );
}

test.before(async () => {
  const env = loadEnv();
  adminConn = await mysql.createConnection({
    host: env.DB_HOST,
    port: env.DB_PORT,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    multipleStatements: true,
  });

  await seedPre004CollidingDatabase(adminConn, TEST_DB, env);

  // Execute 004_workstream3_doctors.sql TWICE to verify idempotency and single-run ID conversion
  const sql004 = await fs.readFile(path.join(migrationsDir, '004_workstream3_doctors.sql'), 'utf8');
  await adminConn.query(sql004);
  await adminConn.query(sql004);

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
    await adminConn.query(`DROP DATABASE IF EXISTS \`${CRASH_DB_A}\``);
    await adminConn.query(`DROP DATABASE IF EXISTS \`${CRASH_DB_B}\``);
    await adminConn.end();
  }
});

test('004_workstream3_doctors.sql preserves tokens/audits, cleanly remaps colliding IDs, prevents duplicate/bad profiles, and cleans checkpoint table', async () => {
  const profiles = await query(
    'SELECT id, staff_user_id, branch_id, department_id, availability_status, is_active FROM doctor_profiles ORDER BY id ASC'
  );
  assert.equal(profiles.length, 2);

  const betaProfile = profiles.find((p) => p.staff_user_id === 2);
  const alphaProfile = profiles.find((p) => p.staff_user_id === 10);
  assert.ok(betaProfile && alphaProfile);
  assert.equal(betaProfile.id, 1);
  assert.equal(alphaProfile.id, 2);
  assert.equal(betaProfile.availability_status, 'off_duty');

  // Duplicate doctor profile for same staff_user_id must be rejected by UNIQUE constraint
  await assert.rejects(
    () =>
      query(
        'INSERT INTO doctor_profiles (staff_user_id, branch_id, department_id) VALUES (?, 1, 1)',
        [10]
      ),
    (err) => err?.code === 'ER_DUP_ENTRY'
  );

  // Checkpoint table removed after full completion
  const [remapTables] = await adminConn.query(
    'SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?',
    [TEST_DB, '_migration_004_doctor_remap']
  );
  assert.equal(remapTables.length, 0);

  const tokens = await query(
    'SELECT id, queue_date, sequence_number, token_number, status, assigned_doctor_id, reassignment_required FROM tokens ORDER BY id ASC'
  );
  assert.equal(tokens.length, 3);
  assert.equal(tokens[0].token_number, 'GEN-001');
  assert.equal(tokens[0].assigned_doctor_id, alphaProfile.id);
  assert.equal(tokens[1].assigned_doctor_id, betaProfile.id);
  assert.equal(tokens[2].assigned_doctor_id, alphaProfile.id);
  assert.equal(tokens[2].status, 'completed');

  const auditRows = await query('SELECT branch_id, action, entity_id FROM audit_logs ORDER BY id ASC');
  assert.equal(auditRows.length, 1);
  assert.equal(auditRows[0].action, 'TOKEN_ISSUED');
  assert.equal(auditRows[0].entity_id, 1);

  const depts = await query('SELECT id, assignment_mode FROM departments ORDER BY id ASC');
  assert.equal(depts[0].assignment_mode, 'single_doctor');

  // Preserve historical references: deleting a staff user with a doctor_profile fails (ON DELETE RESTRICT)
  await assert.rejects(
    () => query('DELETE FROM staff_users WHERE id = 10'),
    (err) => err?.code === 'ER_ROW_IS_REFERENCED_2'
  );

  // Composite FK blocks assigning a doctor profile to a token from another department
  await assert.rejects(
    () =>
      query(
        `INSERT INTO tokens (
           branch_id, department_id, queue_date, sequence_number, token_number,
           patient_name, patient_phone, priority, status, assigned_doctor_id
         ) VALUES (1, 2, '2026-12-16', 1, 'CARD-001', 'Wrong Dept', '9876543299', 'normal', 'waiting', ?)`,
        [alphaProfile.id]
      ),
    (err) => err?.code === 'ER_NO_REFERENCED_ROW_2'
  );
});

test('004_workstream3_doctors.sql recovers cleanly from interruption after dropping old FK and after commit before adding new FK', async () => {
  const env = loadEnv();
  const fullSql004 = await fs.readFile(path.join(migrationsDir, '004_workstream3_doctors.sql'), 'utf8');

  // Crash Simulation A: interrupt immediately AFTER dropping fk_tokens_assigned_doctor and BEFORE UPDATE START TRANSACTION
  await seedPre004CollidingDatabase(adminConn, CRASH_DB_A, env);
  const splitMarkerA = 'START TRANSACTION;';
  const prefixA = fullSql004.slice(0, fullSql004.indexOf(splitMarkerA));
  await adminConn.query(prefixA);

  // Verify crashed intermediate state: old FK gone, tokens still carry legacy staff IDs (10, 2, 10), checkpoint has converted=0
  const [oldFkA] = await adminConn.query(
    `SELECT COUNT(*) AS cnt FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'tokens' AND CONSTRAINT_NAME = 'fk_tokens_assigned_doctor'`,
    [CRASH_DB_A]
  );
  assert.equal(oldFkA[0].cnt, 0);
  const [preResumeTokensA] = await adminConn.query('SELECT id, assigned_doctor_id FROM tokens ORDER BY id');
  assert.deepEqual(preResumeTokensA.map((t) => t.assigned_doctor_id), [10, 2, 10]);

  // Resume full 004 migration -> must recover using _migration_004_doctor_remap (not rely on old FK existence!)
  await adminConn.query(fullSql004);
  const [recoveredTokensA] = await adminConn.query('SELECT id, assigned_doctor_id FROM tokens ORDER BY id');
  assert.deepEqual(recoveredTokensA.map((t) => t.assigned_doctor_id), [2, 1, 2]);
  const [newFkA] = await adminConn.query(
    `SELECT COUNT(*) AS cnt FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'tokens' AND CONSTRAINT_NAME = 'fk_tokens_assigned_doc_dept_branch'`,
    [CRASH_DB_A]
  );
  assert.equal(newFkA[0].cnt, 1);
  const [leftoverA] = await adminConn.query(
    `SELECT COUNT(*) AS cnt FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = '_migration_004_doctor_remap'`,
    [CRASH_DB_A]
  );
  assert.equal(leftoverA[0].cnt, 0);

  // Crash Simulation B: interrupt AFTER COMMIT of token conversion and BEFORE adding fk_tokens_assigned_doc_dept_branch
  await seedPre004CollidingDatabase(adminConn, CRASH_DB_B, env);
  const splitMarkerB = '-- 6. Supporting indexes';
  const prefixB = fullSql004.slice(0, fullSql004.indexOf(splitMarkerB));
  await adminConn.query(prefixB);

  const [midStateTokensB] = await adminConn.query('SELECT id, assigned_doctor_id FROM tokens ORDER BY id');
  assert.deepEqual(midStateTokensB.map((t) => t.assigned_doctor_id), [2, 1, 2]);

  // Resume full 004 migration -> must NOT double-map colliding ID 2 -> 1!
  await adminConn.query(fullSql004);
  const [recoveredTokensB] = await adminConn.query('SELECT id, assigned_doctor_id FROM tokens ORDER BY id');
  assert.deepEqual(recoveredTokensB.map((t) => t.assigned_doctor_id), [2, 1, 2]);
  const [newFkB] = await adminConn.query(
    `SELECT COUNT(*) AS cnt FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'tokens' AND CONSTRAINT_NAME = 'fk_tokens_assigned_doc_dept_branch'`,
    [CRASH_DB_B]
  );
  assert.equal(newFkB[0].cnt, 1);

  // Switch connection back to main pool DB before pool tests continue cleanly
  await adminConn.changeUser({ database: TEST_DB });
});

test('explicit availability policy (busy != available), doctor identity resolution, runtime tokens/auth, and soft deactivation work end-to-end on real MySQL', async () => {
  const fixedNow = new Date('2026-12-16T06:00:00.000Z');
  const writeAudit = (entry, conn) =>
    conn
      ? recordAuditLog(entry, conn)
      : recordAuditLog(entry, { execute: async (sql, params) => [await query(sql, params)] });

  const authService = createAuthService({
    query,
    withTransaction,
    recordAuditLog: writeAudit,
    jwtConfigProvider: () => ({
      secret: 'mediqueue-integration-test-secret-at-least-32-chars',
      expiresIn: '1h',
    }),
    nowProvider: () => fixedNow,
  });
  const branchSvc = createBranchService({
    query,
    branchDefaultsProvider: () => ({ defaultBranchCode: 'MAIN', defaultTimeZone: 'Asia/Kolkata' }),
  });
  const departmentService = createDepartmentService({
    query,
    withTransaction,
    recordAuditLog: writeAudit,
    branchService: branchSvc,
  });
  const doctorService = createDoctorService({
    query,
    withTransaction,
    recordAuditLog: writeAudit,
    nowProvider: () => fixedNow,
  });
  const tokenService = createTokenService({
    query,
    withTransaction,
    recordAuditLog: writeAudit,
    emitPublicQueueUpdate: () => {},
    nowProvider: () => fixedNow,
    branchService: branchSvc,
  });

  // Admin staff account cannot resolve a doctor profile
  await assert.rejects(() => doctorService.resolveDoctorAccount(1, 1), ForbiddenError);

  // Switch GEN department (id=1) to multi_doctor
  const updatedDept = await departmentService.updateDepartment({
    id: 1,
    assignmentMode: 'multi_doctor',
    actor: { id: 1, branchId: 1, role: 'admin' },
  });
  assert.equal(updatedDept.assignmentMode, 'multi_doctor');

  // Advance staff_users.AUTO_INCREMENT so new staff_user_id (50) != doctor_profile_id (3)
  await query('ALTER TABLE staff_users AUTO_INCREMENT = 50');

  const createdDoc = await authService.createStaffUser({
    fullName: 'Dr. Gamma New',
    email: 'gamma@test.local',
    password: 'Password123!',
    role: 'doctor',
    departmentId: 1,
    specialization: 'General Physician',
    roomNumber: 'G-105',
    actor: { id: 1, branchId: 1, role: 'admin' },
  });

  assert.equal(createdDoc.id, 50);
  assert.ok(createdDoc.doctorProfileId > 0 && createdDoc.doctorProfileId < 50);

  // Newly created doctor defaults to off_duty -> NOT eligible for assignment
  const gammaProfile = await doctorService.getDoctorById({
    doctorProfileId: createdDoc.doctorProfileId,
    actor: { id: 1, branchId: 1, role: 'admin' },
  });
  assert.equal(gammaProfile.availabilityStatus, 'off_duty');
  assert.equal(gammaProfile.isAvailableForAutoAssignment, false);
  assert.equal(gammaProfile.isEligibleForWalkInAssignment, false);

  // Auth login & /me hydrate doctorProfileId alongside staff_users.id
  const loginRes = await authService.loginStaff({
    email: 'gamma@test.local',
    password: 'Password123!',
  });
  assert.equal(loginRes.user.id, 50);
  assert.equal(loginRes.user.doctorProfileId, createdDoc.doctorProfileId);

  // Explicit availability policy: busy excluded from automatic assignment eligibility
  await doctorService.updateDoctorAvailability({
    availabilityStatus: 'available',
    actor: { id: 10, branchId: 1, role: 'doctor' },
  });
  await doctorService.updateDoctorAvailability({
    availabilityStatus: 'busy',
    actor: { id: 2, branchId: 1, role: 'doctor' },
  });
  await doctorService.updateDoctorAvailability({
    availabilityStatus: 'on_break',
    actor: { id: 50, branchId: 1, role: 'doctor' },
  });

  const availableNow = await doctorService.listAvailableDoctorsForAssignment({
    departmentId: 1,
    actor: { id: 1, branchId: 1, role: 'admin' },
  });
  assert.deepEqual(
    availableNow.map((d) => d.staffUserId),
    [10]
  );

  // Disabling walk-ins (is_accepting_walk_ins = 0) keeps operational availability intact
  const walkInOffRes = await doctorService.updateDoctorAvailability({
    availabilityStatus: 'available',
    isAcceptingWalkIns: false,
    actor: { id: 10, branchId: 1, role: 'doctor' },
  });
  assert.equal(walkInOffRes.doctor.availabilityStatus, 'available');
  assert.equal(walkInOffRes.doctor.isAcceptingWalkIns, false);
  assert.equal(walkInOffRes.doctor.isAvailableForAutoAssignment, true);
  assert.equal(walkInOffRes.doctor.isEligibleForWalkInAssignment, false);

  const opAvailable = await doctorService.listAvailableDoctorsForAssignment({
    departmentId: 1,
    walkInOnly: false,
    actor: { id: 1, branchId: 1, role: 'admin' },
  });
  assert.deepEqual(
    opAvailable.map((d) => d.staffUserId),
    [10]
  );
  const walkInEligible = await doctorService.listAvailableDoctorsForAssignment({
    departmentId: 1,
    walkInOnly: true,
    actor: { id: 1, branchId: 1, role: 'admin' },
  });
  assert.deepEqual(walkInEligible, []);

  // Re-enable walk-ins for Alpha (10); Alpha ('available') + Beta ('busy') = 2 active attending doctors
  await doctorService.updateDoctorAvailability({
    availabilityStatus: 'available',
    isAcceptingWalkIns: true,
    actor: { id: 10, branchId: 1, role: 'doctor' },
  });

  // Multi-doctor cannot switch to single_doctor while Alpha ('available') and Beta ('busy') both actively attend
  await assert.rejects(
    () =>
      departmentService.updateDepartment({
        id: 1,
        assignmentMode: 'single_doctor',
        actor: { id: 1, branchId: 1, role: 'admin' },
      }),
    ConflictError
  );

  // Alpha steps off to 'on_break', leaving only Beta ('busy') attending -> switch to single_doctor succeeds
  await doctorService.updateDoctorAvailability({
    availabilityStatus: 'on_break',
    actor: { id: 10, branchId: 1, role: 'doctor' },
  });
  await departmentService.updateDepartment({
    id: 1,
    assignmentMode: 'single_doctor',
    actor: { id: 1, branchId: 1, role: 'admin' },
  });

  // In single_doctor mode, Beta ('busy') still occupies the attending slot:
  // Gamma cannot become 'available' while Beta is 'busy'
  await assert.rejects(
    () =>
      doctorService.updateDoctorAvailability({
        availabilityStatus: 'available',
        actor: { id: 50, branchId: 1, role: 'doctor' },
      }),
    ConflictError
  );

  // Once Beta steps to 'on_break', Alpha can become 'available'
  await doctorService.updateDoctorAvailability({
    availabilityStatus: 'on_break',
    actor: { id: 2, branchId: 1, role: 'doctor' },
  });
  await doctorService.updateDoctorAvailability({
    availabilityStatus: 'available',
    actor: { id: 10, branchId: 1, role: 'doctor' },
  });

  // Bring isolated DB up to 005 after verifying 004 schema/policy behavior above so tokenService works on current code
  const sql005 = await fs.readFile(path.join(migrationsDir, '005_workstream3_assignment.sql'), 'utf8');
  await adminConn.query(sql005);

  // Test existing single-doctor department runtime compatibility after 004/005:
  // Issue CARD-001 (dept 2, single_doctor) while doctor is off_duty (unassigned fallback), then set available and call-next!
  const cardDoc = await authService.createStaffUser({
    fullName: 'Dr. Delta Card',
    email: 'delta@test.local',
    password: 'Password123!',
    role: 'doctor',
    departmentId: 2,
    actor: { id: 1, branchId: 1, role: 'admin' },
  });
  assert.notEqual(cardDoc.id, cardDoc.doctorProfileId);

  const issuedCard = await tokenService.issueToken({
    departmentId: 2,
    patientName: 'Cardiology Patient',
    patientPhone: '9876543288',
    actor: { id: 1, branchId: 1, role: 'admin' },
  });
  assert.equal(issuedCard.tokenNumber, 'CARD-001');
  assert.equal(issuedCard.assignedDoctorId, null);

  await doctorService.updateDoctorAvailability({
    availabilityStatus: 'available',
    isAcceptingWalkIns: true,
    actor: { id: cardDoc.id, branchId: 1, role: 'doctor' },
  });

  // Doctor claims waiting token via callNextToken -> must assign doctor_profiles.id, NEVER staff_users.id
  const calledCard = await tokenService.callNextToken({
    departmentId: 2,
    actor: { id: cardDoc.id, branchId: 1, role: 'doctor', departmentId: 2 },
  });
  assert.equal(calledCard.assignedDoctorId, cardDoc.doctorProfileId);
  assert.notEqual(calledCard.assignedDoctorId, cardDoc.id);
  assert.equal(calledCard.assignedDoctorName, 'Dr. Delta Card');

  const trackedCard = await tokenService.trackPublicToken({ tokenNumber: 'CARD-001' });
  assert.equal(trackedCard.token.assignedDoctorId, cardDoc.doctorProfileId);
  assert.equal(trackedCard.token.assignedDoctorName, 'Dr. Delta Card');
  assert.equal('patient_phone' in trackedCard.token, false);

  // Alpha needs Beta back to 'busy' only after Alpha finishes — first set Beta 'busy' while Alpha 'on_break'
  // Wait: Alpha is currently 'available' with waiting GEN-001, and Beta is 'on_break' with called GEN-002.
  // Alpha marks unavailable -> waiting GEN-001 flagged without modifying assigned_doctor_id
  const alphaAccount = await doctorService.resolveDoctorAccount(10, 1);
  const availRes = await doctorService.updateDoctorAvailability({
    availabilityStatus: 'unavailable',
    reason: 'Called to ICU',
    actor: { id: 10, branchId: 1, role: 'doctor' },
  });
  assert.equal(availRes.flaggedTokensCount, 1);

  const alphaTokens = await query(
    'SELECT id, token_number, status, assigned_doctor_id, reassignment_required, reassignment_reason FROM tokens WHERE id IN (1, 3) ORDER BY id'
  );
  assert.equal(alphaTokens[0].assigned_doctor_id, alphaAccount.doctorProfileId);
  assert.equal(alphaTokens[0].reassignment_required, 1);
  assert.equal(alphaTokens[1].status, 'completed');
  assert.equal(alphaTokens[1].reassignment_required, 0);

  // Soft deactivation of Doctor Beta preserves doctor_profiles row and flags GEN-002 without silent transfer
  const betaAccount = await doctorService.resolveDoctorAccount(2, 1);
  const deactivatedBeta = await authService.updateStaffActiveStatus({
    targetUserId: 2,
    isActive: false,
    actor: { id: 1, branchId: 1, role: 'admin' },
  });
  assert.equal(deactivatedBeta.isActive, false);
  assert.equal(deactivatedBeta.doctorProfileId, betaAccount.doctorProfileId);

  const betaProfileAfter = await query(
    'SELECT id, is_active, availability_status FROM doctor_profiles WHERE id = ?',
    [betaAccount.doctorProfileId]
  );
  assert.equal(betaProfileAfter.length, 1);
  assert.equal(betaProfileAfter[0].is_active, 0);
  assert.equal(betaProfileAfter[0].availability_status, 'unavailable');

  const betaTokenAfter = await query(
    'SELECT assigned_doctor_id, reassignment_required, reassignment_reason FROM tokens WHERE id = 2'
  );
  assert.equal(betaTokenAfter[0].assigned_doctor_id, betaAccount.doctorProfileId);
  assert.equal(betaTokenAfter[0].reassignment_required, 1);
  assert.equal(betaTokenAfter[0].reassignment_reason, 'Staff account deactivated');
});

test('concurrent doctor availability updates cannot violate single_doctor attending constraint in MySQL', async () => {
  const writeAudit = (entry, conn) =>
    conn
      ? recordAuditLog(entry, conn)
      : recordAuditLog(entry, { execute: async (sql, params) => [await query(sql, params)] });

  const authService = createAuthService({
    query,
    withTransaction,
    recordAuditLog: writeAudit,
  });
  const branchSvc = createBranchService({
    query,
    branchDefaultsProvider: () => ({ defaultBranchCode: 'MAIN', defaultTimeZone: 'Asia/Kolkata' }),
  });
  const departmentService = createDepartmentService({
    query,
    withTransaction,
    recordAuditLog: writeAudit,
    branchService: branchSvc,
  });
  const doctorService = createDoctorService({
    query,
    withTransaction,
    recordAuditLog: writeAudit,
  });

  const orthoDept = await departmentService.createDepartment({
    code: 'ORTH',
    name: 'Orthopedics',
    assignmentMode: 'single_doctor',
    actor: { id: 1, branchId: 1, role: 'admin' },
  });

  const doc1 = await authService.createStaffUser({
    fullName: 'Dr. Ortho One',
    email: 'ortho1@test.local',
    password: 'Password123!',
    role: 'doctor',
    departmentId: orthoDept.id,
    actor: { id: 1, branchId: 1, role: 'admin' },
  });
  const doc2 = await authService.createStaffUser({
    fullName: 'Dr. Ortho Two',
    email: 'ortho2@test.local',
    password: 'Password123!',
    role: 'doctor',
    departmentId: orthoDept.id,
    actor: { id: 1, branchId: 1, role: 'admin' },
  });

  // Race 1: both attempt 'available' concurrently in a single_doctor department
  const raceAvailable = await Promise.allSettled([
    doctorService.updateDoctorAvailability({
      availabilityStatus: 'available',
      actor: { id: doc1.id, branchId: 1, role: 'doctor' },
    }),
    doctorService.updateDoctorAvailability({
      availabilityStatus: 'available',
      actor: { id: doc2.id, branchId: 1, role: 'doctor' },
    }),
  ]);

  assert.equal(raceAvailable.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(
    raceAvailable.filter((r) => r.status === 'rejected' && r.reason instanceof ConflictError).length,
    1
  );

  // Reset both to off_duty
  await doctorService.updateDoctorAvailability({
    targetDoctorProfileId: doc1.doctorProfileId,
    availabilityStatus: 'off_duty',
    actor: { id: 1, branchId: 1, role: 'admin' },
  });
  await doctorService.updateDoctorAvailability({
    targetDoctorProfileId: doc2.doctorProfileId,
    availabilityStatus: 'off_duty',
    actor: { id: 1, branchId: 1, role: 'admin' },
  });

  // Race 2: one marks 'busy' while the other concurrently marks 'available' in single_doctor department
  const raceBusyVsAvailable = await Promise.allSettled([
    doctorService.updateDoctorAvailability({
      availabilityStatus: 'busy',
      actor: { id: doc1.id, branchId: 1, role: 'doctor' },
    }),
    doctorService.updateDoctorAvailability({
      availabilityStatus: 'available',
      actor: { id: doc2.id, branchId: 1, role: 'doctor' },
    }),
  ]);

  assert.equal(raceBusyVsAvailable.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(
    raceBusyVsAvailable.filter((r) => r.status === 'rejected' && r.reason instanceof ConflictError)
      .length,
    1
  );

  const activeAttending = await query(
    `SELECT id, availability_status
       FROM doctor_profiles
      WHERE department_id = ?
        AND is_active = 1
        AND availability_status IN ('available', 'busy')`,
    [orthoDept.id]
  );
  assert.equal(activeAttending.length, 1);
});
