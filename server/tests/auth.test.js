import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { authorize, createAuthenticate } from '../src/middleware/auth.js';
import { ForbiddenError, UnauthorizedError } from '../src/utils/errors.js';

const TEST_SECRET = 'mediqueue-test-secret-minimum-32-characters-long';

function runMiddleware(mw, req) {
  return new Promise((resolve) => {
    mw(req, {}, (err) => resolve(err ?? null));
  });
}

test('authenticate rejects missing authorization header and legacy JWT without tv claim', async () => {
  process.env.JWT_SECRET = TEST_SECRET;
  const authenticate = createAuthenticate({
    findStaffAuthState: async () => {
      throw new Error('Should not query DB when header or tv claim is invalid');
    },
  });

  const missingErr = await runMiddleware(authenticate, { headers: {} });
  assert.ok(missingErr instanceof UnauthorizedError);

  const legacyToken = jwt.sign(
    { sub: 7, role: 'receptionist', departmentId: 2 },
    TEST_SECRET,
    { expiresIn: '1h' }
  );
  const legacyErr = await runMiddleware(authenticate, {
    headers: { authorization: `Bearer ${legacyToken}` },
  });
  assert.ok(legacyErr instanceof UnauthorizedError);
});

test('authenticate checks current DB state on every request and hydrates fresh staff fields', async () => {
  process.env.JWT_SECRET = TEST_SECRET;
  let dbState = {
    id: 7,
    branchId: 1,
    role: 'receptionist',
    departmentId: 2,
    email: 'desk@mediqueue.local',
    fullName: 'Desk Staff',
    isActive: true,
    tokenVersion: 1,
    branchIsActive: true,
  };
  let lookups = 0;

  const authenticate = createAuthenticate({
    findStaffAuthState: async (id) => {
      lookups += 1;
      return id === 7 ? { ...dbState } : null;
    },
  });

  const token = jwt.sign({ sub: 7, tv: 1, role: 'receptionist' }, TEST_SECRET, { expiresIn: '1h' });

  const req1 = { headers: { authorization: `Bearer ${token}` } };
  const err1 = await runMiddleware(authenticate, req1);
  assert.equal(err1, null);
  assert.equal(req1.user.id, 7);
  assert.equal(req1.user.branchId, 1);
  assert.equal(req1.user.role, 'receptionist');
  assert.equal(req1.user.departmentId, 2);

  // Role changed in DB without re-login -> reflected immediately
  dbState = { ...dbState, role: 'admin', departmentId: null };
  const req2 = { headers: { authorization: `Bearer ${token}` } };
  const err2 = await runMiddleware(authenticate, req2);
  assert.equal(err2, null);
  assert.equal(req2.user.role, 'admin');
  assert.equal(lookups, 2);

  // Token version incremented -> immediately rejected (401)
  dbState = { ...dbState, tokenVersion: 2 };
  const revokedErr = await runMiddleware(authenticate, {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.ok(revokedErr instanceof UnauthorizedError);

  // Inactive staff -> immediately rejected (403)
  dbState = { ...dbState, tokenVersion: 1, isActive: false };
  const inactiveUserErr = await runMiddleware(authenticate, {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.ok(inactiveUserErr instanceof ForbiddenError);

  // Inactive branch -> immediately rejected (403)
  dbState = { ...dbState, isActive: true, branchIsActive: false };
  const inactiveBranchErr = await runMiddleware(authenticate, {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.ok(inactiveBranchErr instanceof ForbiddenError);
});

test('authorize enforces role-based access control', async () => {
  const guard = authorize('admin', 'doctor');

  const denied = await runMiddleware(guard, { user: { id: 7, role: 'receptionist' } });
  assert.ok(denied instanceof ForbiddenError);

  const allowed = await runMiddleware(guard, { user: { id: 9, role: 'doctor' } });
  assert.equal(allowed, null);
});
