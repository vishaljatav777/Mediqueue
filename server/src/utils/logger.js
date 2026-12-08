const REDACTED_KEYS = new Set([
  'password',
  'password_hash',
  'patient_phone',
  'patientPhone',
  'phone',
  'token',
  'authorization',
  'jwt',
  'secret',
]);

export function redactPii(value) {
  if (Array.isArray(value)) {
    return value.map(redactPii);
  }
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const clean = {};
    for (const [key, val] of Object.entries(value)) {
      if (REDACTED_KEYS.has(key)) {
        clean[key] = '[REDACTED]';
      } else {
        clean[key] = redactPii(val);
      }
    }
    return clean;
  }
  return value;
}

function writeLog(level, message, meta = {}) {
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    message,
    ...redactPii(meta),
  };
  const line = JSON.stringify(entry);
  if (level === 'error') {
    console.error(line);
  } else {
    console.log(line);
  }
}

export const logger = {
  info: (message, meta) => writeLog('info', message, meta),
  warn: (message, meta) => writeLog('warn', message, meta),
  error: (message, meta) => writeLog('error', message, meta),
};
