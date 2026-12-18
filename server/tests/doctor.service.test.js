import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createAuthService } from '../src/services/auth.service.js';
import { createDepartmentService } from '../src/services/department.service.js';
import {
  createDoctorService,
  isDoctorAvailableForAutoAssignment,
  isDoctorEligibleForWalkInAutoAssignment,
} from '../src/services/doctor.service.js';
import { ConflictError, ForbiddenError, ValidationError } from '../src/utils/errors.js';

const TEST_SECRET = 'mediqueue-test-secret-minimum-32-characters-long';

function signToken(role, id, branchId = 1) {
  process.env.JWT_SECRET = TEST_SECRET;
  return jwt.sign(
    { sub: id, tv: 1, branchId, role, email: `${role}@mediqueue.local`, fullName: role },
    TEST_SECRET,
    { expiresIn: '1h' }
  );
}

test('resolveDoctorAccount returns canonical doctor_profiles.id distinct from staff_users.id', async () => {
  const service = createDoctorService({
    query: async (_sql, params) => {
      if (params[0] === 15 && params[1] === 1) {
        return [
          {
            doctor_profile_id: 42,
            staff_user_id: 15,
            branch_id: 1,
            department_id: 2,
            availability_status: 'available',
            is_accepting_walk_ins: 1,
            is_active: 1,
            role: 'doctor',
            staff_is_active: 1,
            full_name: 'Dr. Nair',
            branch_is_active: 1,
          },
        ];
      }
      return [];
    },
  });

  const resolved = await service.resolveDoctorAccount(15, 1);
  assert.equal(resolved.doctorProfileId, 42);
  assert.equal(resolved.staffUserId, 15);
  assert.notEqual(resolved.doctorProfileId, resolved.staffUserId);
  assert.equal(resolved.departmentId, 2);

  await assert.rejects(() => service.resolveDoctorAccount(99, 1), ForbiddenError);
});

test('createStaffUser requires departmentId for doctor accounts and creates linked doctor_profiles', async () => {
  const executed = [];
  const audits = [];

  const service = createAuthService({
    query: async () => [
      {
        id: 10,
        branch_id: 1,
        full_name: 'Dr. Meera',
        email: 'meera@mediqueue.local',
        role: 'doctor',
        doctor_profile_id: 33,
        department_id: 2,
        department_code: 'CARD',
        department_name: 'Cardiology',
        is_active: 1,
        created_at: '2026-12-16T10:00:00.000Z',
      },
    ],
    withTransaction: async (fn) =>
      fn({
        execute: async (sql) => {
          executed.push(sql);
          if (sql.includes('FROM departments')) {
            return [[{ id: 2, branch_id: 1, is_active: 1 }]];
          }
          if (sql.includes('INSERT INTO staff_users')) {
            return [{ insertId: 10 }];
          }
          if (sql.includes('INSERT INTO doctor_profiles')) {
            return [{ insertId: 33 }];
          }
          return [{}];
        },
      }),
    recordAuditLog: async (event) => {
      audits.push(event);
      return 1;
    },
  });

  await assert.rejects(
    () =>
      service.createStaffUser({
        fullName: 'Dr. Missing Dept',
        email: 'nodept@mediqueue.local',
        password: 'Password123!',
        role: 'doctor',
        departmentId: null,
        actor: { id: 1, branchId: 1, role: 'admin' },
      }),
    ValidationError
  );

  const created = await service.createStaffUser({
    fullName: 'Dr. Meera',
    email: 'meera@mediqueue.local',
    password: 'Password123!',
    role: 'doctor',
    departmentId: 2,
    specialization: 'Cardiology',
    roomNumber: 'C-102',
    actor: { id: 1, branchId: 1, role: 'admin' },
  });

  assert.equal(created.id, 10);
  assert.equal(created.doctorProfileId, 33);
  assert.ok(executed.some((s) => s.includes('INSERT INTO doctor_profiles')));
  assert.equal(audits[0].metadata.doctorProfileId, 33);
});

test('updateStaffActiveStatus soft-deactivates doctor profile and flags tokens without modifying assigned_doctor_id', async () => {
  const executed = [];
  const audits = [];

  const service = createAuthService({
    query: async () => [
      {
        id: 10,
        branch_id: 1,
        full_name: 'Dr. Meera',
        email: 'meera@mediqueue.local',
        role: 'doctor',
        doctor_profile_id: 33,
        department_id: 2,
        is_active: 0,
      },
    ],
    withTransaction: async (fn) =>
      fn({
        execute: async (sql, params) => {
          executed.push({ sql, params });
          if (sql.includes('FROM branches')) return [[{ timezone: 'Asia/Kolkata' }]];
          if (sql.includes('FROM staff_users')) return [[{ id: 10, branch_id: 1, role: 'doctor', is_active: 1 }]];
          if (sql.includes('FROM doctor_profiles')) return [[{ id: 33 }]];
          if (sql.includes('FROM tokens')) return [[{ id: 201 }, { id: 202 }]];
          return [{}];
        },
      }),
    recordAuditLog: async (event) => {
      audits.push(event);
      return 1;
    },
    nowProvider: () => new Date('2026-12-16T06:00:00.000Z'),
  });

  const user = await service.updateStaffActiveStatus({
    targetUserId: 10,
    isActive: false,
    actor: { id: 1, branchId: 1, role: 'admin' },
  });

  assert.equal(user.isActive, false);
  assert.equal(executed.some((q) => q.sql.includes('DELETE FROM doctor_profiles')), false);
  assert.ok(executed.some((q) => q.sql.includes('UPDATE doctor_profiles') && q.sql.includes('is_active = 0')));
  const tokenUpdate = executed.find((q) => q.sql.includes('UPDATE tokens'));
  assert.ok(tokenUpdate);
  assert.equal(tokenUpdate.sql.includes('assigned_doctor_id ='), false);
  assert.equal(audits[0].metadata.flaggedTokensCount, 2);
});

test('updateDoctorAvailability enforces ownership, single_doctor cap, non-silent unavailability flagging, and post-commit alerts', async () => {
  const queries = [];
  const staffAlerts = [];
  const publicEmits = [];
  let assignmentMode = 'single_doctor';
  let otherActiveDoctorExists = false;

  const service = createDoctorService({
    query: async (sql, params) => {
      if (sql.includes('dp.staff_user_id = ?')) {
        return [
          {
            doctor_profile_id: 42,
            staff_user_id: params[0],
            branch_id: 1,
            department_id: 1,
            availability_status: 'available',
            is_accepting_walk_ins: 1,
            is_active: 1,
            role: 'doctor',
            staff_is_active: 1,
            full_name: 'Dr. Rao',
            branch_is_active: 1,
          },
        ];
      }
      if (sql.includes('FROM tokens t')) {
        return [
          {
            id: 501,
            branch_id: 1,
            department_id: 1,
            department_code: 'GEN',
            department_name: 'General Medicine',
            queue_date: '2026-12-16',
            sequence_number: 1,
            token_number: 'GEN-001',
            priority: 'normal',
            status: 'waiting',
            assigned_doctor_id: 42,
            reassignment_required: 1,
            reassignment_reason: 'Emergency leave',
            patient_phone: '9876543210',
            created_at: '2026-12-16T06:00:00.000Z',
          },
          {
            id: 502,
            branch_id: 1,
            department_id: 1,
            department_code: 'GEN',
            department_name: 'General Medicine',
            queue_date: '2026-12-16',
            sequence_number: 2,
            token_number: 'GEN-002',
            priority: 'normal',
            status: 'waiting',
            assigned_doctor_id: 42,
            reassignment_required: 1,
            reassignment_reason: 'Emergency leave',
            patient_phone: '9876543211',
            created_at: '2026-12-16T06:00:00.000Z',
          },
        ];
      }
      return [
        {
          id: 42,
          staff_user_id: 15,
          branch_id: 1,
          department_id: 1,
          assignment_mode: assignmentMode,
          full_name: 'Dr. Rao',
          email: 'rao@mediqueue.local',
          availability_status: 'unavailable',
          availability_reason: 'Emergency leave',
          is_accepting_walk_ins: 1,
          is_active: 1,
          staff_is_active: 1,
        },
      ];
    },
    withTransaction: async (fn) =>
      fn({
        execute: async (sql, params) => {
          queries.push({ sql, params });
          if (sql.includes('FROM branches')) return [[{ id: 1, timezone: 'Asia/Kolkata', is_active: 1 }]];
          if (sql.includes('FROM doctor_profiles WHERE id = ?') && !sql.includes('availability_status')) {
            return [[{ id: 42, staff_user_id: 15, branch_id: 1, department_id: 1 }]];
          }
          if (sql.includes('FROM departments')) {
            return [[{ id: 1, branch_id: 1, is_active: 1, assignment_mode: assignmentMode }]];
          }
          if (sql.includes('FROM staff_users')) return [[{ id: 15, role: 'doctor', is_active: 1 }]];
          if (sql.includes('availability_status, availability_reason')) {
            return [[{ id: 42, staff_user_id: 15, branch_id: 1, department_id: 1, availability_status: 'available', availability_reason: null, is_accepting_walk_ins: 1, is_active: 1 }]];
          }
          if (sql.includes('dp.id != ?')) {
            return otherActiveDoctorExists ? [[{ id: 99 }]] : [[]][0] ? [[]] : [[]];
          }
          if (sql.includes('FROM tokens')) {
            return [[{ id: 501 }, { id: 502 }]];
          }
          return [{}];
        },
      }),
    recordAuditLog: async () => 1,
    emitPublicQueueUpdate: (eventName, payload) => publicEmits.push({ eventName, payload }),
    emitStaffBranchAlert: (eventName, payload) => staffAlerts.push({ eventName, payload }),
    nowProvider: () => new Date('2026-12-16T06:00:00.000Z'),
  });

  // Doctor cannot update another doctor's doctor_profiles.id
  await assert.rejects(
    () =>
      service.updateDoctorAvailability({
        targetDoctorProfileId: 99,
        availabilityStatus: 'unavailable',
        actor: { id: 15, branchId: 1, role: 'doctor' },
      }),
    ForbiddenError
  );

  // Single-doctor department blocks 2nd concurrent available or busy doctor while another attending doctor is busy/available
  otherActiveDoctorExists = true;
  await assert.rejects(
    () =>
      service.updateDoctorAvailability({
        targetDoctorProfileId: 42,
        availabilityStatus: 'available',
        actor: { id: 15, branchId: 1, role: 'doctor' },
      }),
    ConflictError
  );
  await assert.rejects(
    () =>
      service.updateDoctorAvailability({
        targetDoctorProfileId: 42,
        availabilityStatus: 'busy',
        actor: { id: 15, branchId: 1, role: 'doctor' },
      }),
    ConflictError
  );

  // Marking unavailable flags assigned tokens without modifying assigned_doctor_id
  otherActiveDoctorExists = false;
  const res = await service.updateDoctorAvailability({
    targetDoctorProfileId: null,
    availabilityStatus: 'unavailable',
    reason: 'Emergency leave',
    actor: { id: 15, branchId: 1, role: 'doctor' },
  });

  assert.equal(res.flaggedTokensCount, 2);
  const flagUpdate = queries.find((q) => q.sql.includes('UPDATE tokens'));
  assert.ok(flagUpdate);
  assert.equal(flagUpdate.sql.includes('assigned_doctor_id ='), false);
  assert.ok(flagUpdate.sql.includes('reassignment_required = 1'));
  assert.equal(publicEmits.length, 2);
  assert.equal(publicEmits[0].eventName, 'queue:token_updated');
  assert.equal(staffAlerts.length, 1);
  assert.equal(staffAlerts[0].eventName, 'staff:reassignment_required');
  assert.equal(staffAlerts[0].payload.flaggedTokensCount, 2);
  assert.equal(staffAlerts[0].payload.doctorProfileId, 42);
});

test('departmentService blocks switching multi_doctor to single_doctor with multiple active doctors', async () => {
  const service = createDepartmentService({
    withTransaction: async (fn) =>
      fn({
        execute: async (sql) => {
          if (sql.includes('FROM departments')) {
            return [[{ id: 1, branch_id: 1, name: 'General', assignment_mode: 'multi_doctor', is_active: 1 }]];
          }
          if (sql.includes('FROM doctor_profiles')) {
            return [[{ id: 10 }, { id: 11 }]];
          }
          return [{}];
        },
      }),
  });

  await assert.rejects(
    () =>
      service.updateDepartment({
        id: 1,
        assignmentMode: 'single_doctor',
        actor: { id: 1, branchId: 1, role: 'admin' },
      }),
    ConflictError
  );
});

test('doctor and department/doctor HTTP routes enforce RBAC and validation', async () => {
  const authUsers = {
    1: { id: 1, branchId: 1, role: 'admin', departmentId: null, isActive: true, tokenVersion: 1, branchIsActive: true },
    2: { id: 2, branchId: 1, role: 'receptionist', departmentId: null, isActive: true, tokenVersion: 1, branchIsActive: true },
    3: { id: 3, branchId: 1, role: 'doctor', departmentId: 1, isActive: true, tokenVersion: 1, branchIsActive: true },
  };

  const calls = [];
  const app = createApp({
    findStaffAuthState: async (id) => authUsers[id] ?? null,
    doctorService: {
      listDoctors: async ({ departmentId }) => {
        calls.push(['list', departmentId ?? null]);
        return [{ id: 40, staffUserId: 3, departmentId: departmentId ?? 1 }];
      },
      getDoctorById: async ({ doctorProfileId }) => ({ id: doctorProfileId, staffUserId: 3 }),
      updateDoctorProfile: async ({ doctorProfileId }) => ({ id: doctorProfileId, roomNumber: '204' }),
      updateDoctorAvailability: async ({ targetDoctorProfileId, availabilityStatus }) => ({
        doctor: { id: targetDoctorProfileId ?? 40, availabilityStatus },
        flaggedTokensCount: 0,
      }),
    },
  });

  const unauthRes = await request(app).get('/api/doctors');
  assert.equal(unauthRes.status, 401);

  const listRes = await request(app)
    .get('/api/departments/2/doctors')
    .set('Authorization', `Bearer ${signToken('receptionist', 2)}`);
  assert.equal(listRes.status, 200);
  assert.equal(listRes.body.doctors[0].id, 40);

  const meRecepRes = await request(app)
    .patch('/api/doctors/me/availability')
    .set('Authorization', `Bearer ${signToken('receptionist', 2)}`)
    .send({ availabilityStatus: 'available' });
  assert.equal(meRecepRes.status, 403);

  const meDocRes = await request(app)
    .patch('/api/doctors/me/availability')
    .set('Authorization', `Bearer ${signToken('doctor', 3)}`)
    .send({ availabilityStatus: 'available' });
  assert.equal(meDocRes.status, 200);

  const profileRecepRes = await request(app)
    .patch('/api/doctors/40')
    .set('Authorization', `Bearer ${signToken('receptionist', 2)}`)
    .send({ roomNumber: '204' });
  assert.equal(profileRecepRes.status, 403);

  const profileAdminRes = await request(app)
    .patch('/api/doctors/40')
    .set('Authorization', `Bearer ${signToken('admin', 1)}`)
    .send({ roomNumber: '204' });
  assert.equal(profileAdminRes.status, 200);

  // POST /api/staff rejects doctor without departmentId at route validation
  const badDoctorStaffRes = await request(app)
    .post('/api/staff')
    .set('Authorization', `Bearer ${signToken('admin', 1)}`)
    .send({
      fullName: 'Dr. No Dept',
      email: 'nodept@mediqueue.local',
      password: 'Password123!',
      role: 'doctor',
    });
  assert.equal(badDoctorStaffRes.status, 400);
  assert.equal(badDoctorStaffRes.body.error.code, 'VALIDATION_ERROR');
});

test('isDoctorAvailableForAutoAssignment separates operational availability from walk-in acceptance and excludes busy', () => {
  // Operationally available: active + available, even if walk-ins are disabled
  assert.equal(
    isDoctorAvailableForAutoAssignment({
      isActive: true,
      staffIsActive: true,
      availabilityStatus: 'available',
      isAcceptingWalkIns: true,
    }),
    true
  );
  assert.equal(
    isDoctorAvailableForAutoAssignment({
      isActive: true,
      staffIsActive: true,
      availabilityStatus: 'available',
      isAcceptingWalkIns: false,
    }),
    true
  );

  // Walk-in gate strictly requires isAcceptingWalkIns === true in addition to operational availability
  assert.equal(
    isDoctorEligibleForWalkInAutoAssignment({
      isActive: true,
      staffIsActive: true,
      availabilityStatus: 'available',
      isAcceptingWalkIns: true,
    }),
    true
  );
  assert.equal(
    isDoctorEligibleForWalkInAutoAssignment({
      isActive: true,
      staffIsActive: true,
      availabilityStatus: 'available',
      isAcceptingWalkIns: false,
    }),
    false
  );

  // Busy, on_break, off_duty, and unavailable are ineligible for automatic assignment
  for (const status of ['busy', 'on_break', 'off_duty', 'unavailable']) {
    assert.equal(
      isDoctorAvailableForAutoAssignment({
        isActive: true,
        staffIsActive: true,
        availabilityStatus: status,
        isAcceptingWalkIns: true,
      }),
      false
    );
    assert.equal(
      isDoctorEligibleForWalkInAutoAssignment({
        isActive: true,
        staffIsActive: true,
        availabilityStatus: status,
        isAcceptingWalkIns: true,
      }),
      false
    );
  }

  assert.equal(
    isDoctorAvailableForAutoAssignment({
      isActive: false,
      staffIsActive: true,
      availabilityStatus: 'available',
      isAcceptingWalkIns: true,
    }),
    false
  );
});
