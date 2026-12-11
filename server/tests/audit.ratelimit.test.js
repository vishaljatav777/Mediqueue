import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createAuditService } from '../src/services/audit.service.js';
import { createRateLimiter } from '../src/middleware/rateLimit.js';

const TEST_SECRET = 'mediqueue-test-secret-minimum-32-characters-long';

function signToken(role, id = 1) {
  process.env.JWT_SECRET = TEST_SECRET;
  return jwt.sign(
    { sub: id, tv: 1, branchId: 1, role, departmentId: null, email: `${role}@mediqueue.local`, fullName: role },
    TEST_SECRET,
    { expiresIn: '1h' }
  );
}

test('createRateLimiter enforces maxRequests and sets rate limit headers', () => {
  const limiter = createRateLimiter({ windowMs: 60_000, maxRequests: 2 });
  const headers = {};
  const res = {
    setHeader(name, value) {
      headers[name] = value;
    },
  };
  const req = { ip: '10.0.0.1' };

  const errs = [];
  limiter(req, res, (err) => errs.push(err ?? null));
  limiter(req, res, (err) => errs.push(err ?? null));
  limiter(req, res, (err) => errs.push(err ?? null));

  assert.equal(errs[0], null);
  assert.equal(errs[1], null);
  assert.equal(errs[2].statusCode, 429);
  assert.equal(errs[2].code, 'RATE_LIMITED');
  assert.equal(headers['X-RateLimit-Limit'], '2');
  assert.ok(headers['Retry-After']);
});

test('auditService redacts PII metadata and GET /api/audit-logs enforces admin RBAC', async () => {
  const service = createAuditService({
    query: async () => [
      {
        id: 1,
        actor_user_id: 1,
        actor_name: 'MediQueue Admin',
        actor_role: 'admin',
        action: 'TOKEN_ISSUED',
        entity_type: 'token',
        entity_id: 9,
        metadata: JSON.stringify({ tokenNumber: 'GEN-001', patient_phone: '9999999999' }),
        ip_address: '127.0.0.1',
        created_at: '2026-12-08T10:00:00.000Z',
      },
    ],
  });

  const app = createApp({
    auditService: service,
    findStaffAuthState: async (id) =>
      id === 1
        ? { id: 1, branchId: 1, role: 'admin', departmentId: null, email: 'a@m.local', fullName: 'Admin', isActive: true, tokenVersion: 1, branchIsActive: true }
        : { id: 2, branchId: 1, role: 'receptionist', departmentId: null, email: 'r@m.local', fullName: 'Recep', isActive: true, tokenVersion: 1, branchIsActive: true },
  });

  const recepRes = await request(app)
    .get('/api/audit-logs')
    .set('Authorization', `Bearer ${signToken('receptionist', 2)}`);
  assert.equal(recepRes.status, 403);

  const adminRes = await request(app)
    .get('/api/audit-logs?limit=10')
    .set('Authorization', `Bearer ${signToken('admin', 1)}`);
  assert.equal(adminRes.status, 200);
  assert.equal(adminRes.body.logs.length, 1);
  assert.equal(adminRes.body.logs[0].metadata.tokenNumber, 'GEN-001');
  assert.equal(adminRes.body.logs[0].metadata.patient_phone, '[REDACTED]');
});
