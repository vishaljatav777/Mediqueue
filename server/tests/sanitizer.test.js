import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizePublicQueuePayload, sanitizePublicToken } from '../src/socket/sanitizer.js';
import { redactPii } from '../src/utils/logger.js';

test('sanitizePublicToken strips patient phone numbers and internal notes', () => {
  const rawToken = {
    id: 42,
    department_id: 3,
    department_code: 'GEN',
    department_name: 'General Medicine',
    token_number: 'GEN-014',
    sequence_number: 14,
    patient_name: 'Jane Doe',
    patient_phone: '+919876543210',
    phone: '9876543210',
    notes: 'Private clinical triage note',
    priority: 'normal',
    status: 'waiting',
    assigned_doctor_id: null,
    created_at: '2026-12-08T10:00:00.000Z',
  };

  const sanitized = sanitizePublicToken(rawToken);

  assert.equal(sanitized.id, 42);
  assert.equal(sanitized.tokenNumber, 'GEN-014');
  assert.equal(sanitized.status, 'waiting');
  assert.equal('patient_phone' in sanitized, false);
  assert.equal('patientPhone' in sanitized, false);
  assert.equal('phone' in sanitized, false);
  assert.equal('patient_name' in sanitized, false);
  assert.equal('notes' in sanitized, false);
});

test('sanitizePublicQueuePayload sanitizes token lists without leaking PII', () => {
  const payload = sanitizePublicQueuePayload({
    eventType: 'queue:updated',
    departmentId: 3,
    tokens: [
      { id: 1, token_number: 'GEN-001', sequence_number: 1, priority: 'priority', status: 'called', patient_phone: '9999999999' },
      { id: 2, token_number: 'GEN-002', sequence_number: 2, priority: 'normal', status: 'waiting', patientPhone: '8888888888' },
    ],
  });

  assert.equal(payload.tokens.length, 2);
  for (const item of payload.tokens) {
    assert.equal('patient_phone' in item, false);
    assert.equal('patientPhone' in item, false);
  }
});

test('redactPii masks sensitive keys recursively', () => {
  const redacted = redactPii({
    action: 'CREATE_TOKEN',
    patient_phone: '9876543210',
    nested: { password: 'secret', authorization: 'Bearer abc' },
  });

  assert.equal(redacted.action, 'CREATE_TOKEN');
  assert.equal(redacted.patient_phone, '[REDACTED]');
  assert.equal(redacted.nested.password, '[REDACTED]');
  assert.equal(redacted.nested.authorization, '[REDACTED]');
});
