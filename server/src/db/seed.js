import bcrypt from 'bcryptjs';
import { loadEnv } from '../config/env.js';
import { closePool, createPool, withTransaction } from '../config/db.js';
import { recordAuditLog } from '../services/audit.service.js';
import { logger } from '../utils/logger.js';

const DEFAULT_DEPARTMENTS = [
  { code: 'GEN', name: 'General Medicine' },
  { code: 'CARD', name: 'Cardiology' },
  { code: 'PED', name: 'Pediatrics' },
  { code: 'ORTH', name: 'Orthopedics' },
];

async function runSeed() {
  const env = loadEnv();
  createPool(env);

  try {
    await withTransaction(async (connection) => {
      await connection.execute(
        `INSERT INTO branches (id, code, name, timezone, is_active)
         VALUES (1, ?, 'Main Hospital', ?, 1)
         ON DUPLICATE KEY UPDATE
           code = VALUES(code),
           timezone = VALUES(timezone)`,
        [env.DEFAULT_BRANCH_CODE, env.HOSPITAL_TIMEZONE]
      );

      for (const dept of DEFAULT_DEPARTMENTS) {
        await connection.execute(
          'INSERT IGNORE INTO departments (branch_id, code, name) VALUES (1, ?, ?)',
          [dept.code, dept.name]
        );
      }

      const adminEmail = process.env.SEED_ADMIN_EMAIL?.trim().toLowerCase();
      const adminPassword = process.env.SEED_ADMIN_PASSWORD;
      const adminName = process.env.SEED_ADMIN_NAME?.trim() || 'MediQueue Admin';

      if (adminEmail && adminPassword) {
        const [existing] = await connection.execute(
          'SELECT id FROM staff_users WHERE email = ? LIMIT 1',
          [adminEmail]
        );

        if (existing.length === 0) {
          const passwordHash = await bcrypt.hash(adminPassword, 10);
          const [insertResult] = await connection.execute(
            `INSERT INTO staff_users (branch_id, full_name, email, password_hash, role, department_id)
             VALUES (1, ?, ?, ?, 'admin', NULL)`,
            [adminName, adminEmail, passwordHash]
          );

          await recordAuditLog(
            {
              branchId: 1,
              actorUserId: insertResult.insertId,
              actorRole: 'admin',
              action: 'SEED_ADMIN_CREATED',
              entityType: 'staff_user',
              entityId: insertResult.insertId,
            },
            connection
          );

          logger.info('Seeded initial admin user', { userId: insertResult.insertId });
        } else {
          logger.info('Seed admin user already exists', { userId: existing[0].id });
        }
      } else {
        logger.warn('SEED_ADMIN_EMAIL or SEED_ADMIN_PASSWORD not set; skipped admin user seed');
      }
    });

    logger.info('Database seed completed');
  } finally {
    await closePool();
  }
}

runSeed().catch((err) => {
  logger.error('Seed failed', { errorMessage: err.message });
  process.exit(1);
});
