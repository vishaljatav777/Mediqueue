import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { authenticate, authorize } from '../src/middleware/auth.js';
import { ForbiddenError, UnauthorizedError } from '../src/utils/errors.js';

const TEST_SECRET = 'mediqueue-test-secret-minimum-32-characters-long';

function runMiddleware(mw, req) {
  return new Promise((resolve) => {
    mw(req, {}, (err) => resolve(err ?? null));
  });
}

test('authenticate rejects missing authorization header', async () => {
  process.env.JWT_SECRET = TEST_SECRET;
  const err = await runMiddleware(authenticate, { headers: {} });
  assert.ok(err instanceof UnauthorizedError);
});

test('authenticate attaches user payload for valid JWT', async () => {
  process.env.JWT_SECRET = TEST_SECRET;
  const token = jwt.sign(
    { sub: 7, role: 'receptionist', departmentId: 2, email: 'desk@mediqueue.local', fullName: 'Desk Staff' },
    TEST_SECRET,
    { expiresIn: '1h' }
  );

  const req = { headers: { authorization: `Bearer ${token}` } };
  const err = await runMiddleware(authenticate, req);

  assert.equal(err, null);
  assert.equal(req.user.id, 7);
  assert.equal(req.user.role, 'receptionist');
  assert.equal(req.user.departmentId, 2);
});

test('authorize enforces role-based access control', async () => {
  const guard = authorize('admin', 'doctor');

  const denied = await runMiddleware(guard, { user: { id: 7, role: 'receptionist' } });
  assert.ok(denied instanceof ForbiddenError);

  const allowed = await runMiddleware(guard, { user: { id: 9, role: 'doctor' } });
  assert.equal(allowed, null);
});
