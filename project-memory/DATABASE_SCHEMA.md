# Database Schema

> **Status:** Initial schema (`001_initial_schema.sql`) applied to local MySQL 8.0 and default departments seeded via `server/src/db/seed.js`.

## Design Constraints
- **Engine:** MySQL 8.0 (`InnoDB`, `utf8mb4_unicode_ci`)
- All queries must be parameterized (`?` placeholders).
- Token generation and queue mutations must execute inside explicit transactions (`withTransaction`).
- Audit history must be preserved in `audit_logs`.

## Tables (`server/migrations/001_initial_schema.sql`)

### `schema_migrations` (managed by `server/src/db/migrate.js`)
- `id` (`BIGINT UNSIGNED PK AUTO_INCREMENT`), `filename` (`VARCHAR(255) UNIQUE`), `applied_at` (`TIMESTAMP`).

### `departments`
- `id` (`BIGINT UNSIGNED PK AUTO_INCREMENT`)
- `code` (`VARCHAR(16) UNIQUE`) — short prefix for token numbers (e.g., `GEN`, `CARD`)
- `name` (`VARCHAR(120)`)
- `is_active` (`TINYINT(1) DEFAULT 1`)
- `created_at`, `updated_at` (`TIMESTAMP`)

### `staff_users`
- `id` (`BIGINT UNSIGNED PK AUTO_INCREMENT`)
- `full_name` (`VARCHAR(120)`)
- `email` (`VARCHAR(191) UNIQUE`)
- `password_hash` (`VARCHAR(255)`)
- `role` (`ENUM('admin', 'receptionist', 'doctor')`)
- `department_id` (`BIGINT UNSIGNED NULL`, FK -> `departments.id` `ON DELETE SET NULL`)
- `is_active` (`TINYINT(1) DEFAULT 1`)
- `created_at`, `updated_at` (`TIMESTAMP`)
- Index: `idx_staff_users_role_dept (role, department_id)`

### `queue_counters`
- `department_id` (`BIGINT UNSIGNED`, PK part 1, FK -> `departments.id` `ON DELETE CASCADE`)
- `queue_date` (`DATE`, PK part 2)
- `last_seq` (`INT UNSIGNED DEFAULT 0`)
- `updated_at` (`TIMESTAMP`)
- Purpose: Provides row-level locking (`SELECT ... FOR UPDATE` / atomic increment) per department per day to prevent duplicate token numbers under concurrent requests.

### `tokens`
- `id` (`BIGINT UNSIGNED PK AUTO_INCREMENT`)
- `department_id` (`BIGINT UNSIGNED`, FK -> `departments.id` `ON DELETE RESTRICT`)
- `queue_date` (`DATE`)
- `sequence_number` (`INT UNSIGNED`)
- `token_number` (`VARCHAR(32)`)
- `patient_name` (`VARCHAR(120)`)
- `patient_phone` (`VARCHAR(24)`) — **never exposed on public Socket.IO channels**
- `priority` (`ENUM('normal', 'priority', 'emergency') DEFAULT 'normal'`)
- `status` (`ENUM('waiting', 'called', 'in_consultation', 'completed', 'skipped', 'cancelled') DEFAULT 'waiting'`)
- `assigned_doctor_id` (`BIGINT UNSIGNED NULL`, FK -> `staff_users.id` `ON DELETE SET NULL`)
- `called_at`, `started_at`, `completed_at` (`TIMESTAMP NULL`)
- `notes` (`VARCHAR(500) NULL`)
- `created_by` (`BIGINT UNSIGNED NULL`, FK -> `staff_users.id` `ON DELETE SET NULL`)
- `created_at`, `updated_at` (`TIMESTAMP`)
- Unique Keys: `uq_tokens_dept_date_seq (department_id, queue_date, sequence_number)`, `uq_tokens_date_number (queue_date, token_number)`
- Indexes: `idx_tokens_queue_lookup (department_id, queue_date, status, priority, sequence_number)`, `idx_tokens_patient_phone (patient_phone)`

### `audit_logs`
- `id` (`BIGINT UNSIGNED PK AUTO_INCREMENT`)
- `actor_user_id` (`BIGINT UNSIGNED NULL`, FK -> `staff_users.id` `ON DELETE SET NULL`)
- `actor_role` (`VARCHAR(32) NULL`)
- `action` (`VARCHAR(80)`)
- `entity_type` (`VARCHAR(64)`)
- `entity_id` (`BIGINT UNSIGNED NULL`)
- `metadata` (`JSON NULL`)
- `ip_address` (`VARCHAR(45) NULL`)
- `created_at` (`TIMESTAMP`)
- Indexes: `idx_audit_logs_entity (entity_type, entity_id)`, `idx_audit_logs_created_at (created_at)`

## Migration History
- `001_initial_schema.sql` — Authored & applied 2026-12-08 via `npm --prefix server run migrate`.
- `seed.js` — Executed 2026-12-08; seeded default departments (`GEN`, `CARD`, `PED`, `ORTH`). Admin user seed skipped pending `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` in `server/.env`.
