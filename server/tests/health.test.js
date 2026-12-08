import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app.js';

test('GET /api/health returns service and database status', async () => {
  const app = createApp({
    checkDatabase: async () => [{ ok: 1 }],
  });

  const res = await request(app).get('/api/health');

  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'ok');
  assert.equal(res.body.service, 'mediqueue-server');
  assert.equal(res.body.database, 'connected');
});

test('unknown routes return structured 404 JSON error', async () => {
  const app = createApp();
  const res = await request(app).get('/api/non-existent');

  assert.equal(res.status, 404);
  assert.equal(res.body.error.code, 'NOT_FOUND');
});
