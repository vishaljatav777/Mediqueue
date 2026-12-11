import 'dotenv/config';
import { z } from 'zod';
import { isValidIanaTimeZone } from '../utils/timezone.js';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  CLIENT_ORIGIN: z.string().min(1).default('http://localhost:5173'),
  DB_HOST: z.string().min(1).default('127.0.0.1'),
  DB_PORT: z.coerce.number().int().min(1).max(65535).default(3306),
  DB_USER: z.string().min(1).default('root'),
  DB_PASSWORD: z.string().default(''),
  DB_NAME: z.string().min(1).default('mediqueue'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_EXPIRES_IN: z.string().min(1).default('8h'),
  DEFAULT_BRANCH_CODE: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9]{2,16}$/, 'DEFAULT_BRANCH_CODE must be 2-16 alphanumeric characters')
    .default('MAIN'),
  HOSPITAL_TIMEZONE: z
    .string()
    .trim()
    .default('UTC')
    .refine(isValidIanaTimeZone, 'HOSPITAL_TIMEZONE must be a valid IANA timezone (e.g. Asia/Kolkata, UTC)'),
});

export function loadEnv(rawEnv = process.env) {
  const parsed = envSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  return parsed.data;
}

export function getJwtConfig(rawEnv = process.env) {
  const secret = rawEnv.JWT_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error('JWT_SECRET environment variable must be set (min 32 chars)');
  }
  return {
    secret,
    expiresIn: rawEnv.JWT_EXPIRES_IN || '8h',
  };
}

export function getBranchDefaults(rawEnv = process.env) {
  const timezone = (rawEnv.HOSPITAL_TIMEZONE || 'UTC').trim();
  if (!isValidIanaTimeZone(timezone)) {
    throw new Error(`Invalid HOSPITAL_TIMEZONE: ${timezone}`);
  }
  return {
    defaultBranchCode: (rawEnv.DEFAULT_BRANCH_CODE || 'MAIN').trim().toUpperCase(),
    defaultTimeZone: timezone,
  };
}
