# Database Schema

> **Status:** Live local MySQL 8.0 database `mediqueue` is at migration `003` (`001_initial_schema.sql`, `002_stabilization.sql`, and `003_workstream2_auth.sql` recorded in `schema_migrations`). Workstream 3 (`doctor_profiles`, `assignment_mode`) has not yet been implemented or applied.

## Design Constraints
- **Engine:** MySQL 8.0 (`InnoDB`, `utf8mb4_unicode_ci`)
- All queries must be parameterized (`?` placeholders).
- Token generation and queue mutations must execute inside explicit transactions (`withTransaction` with bounded `ER_LOCK_DEADLOCK` retry).
- `departments` row lock (`FOR UPDATE OF d`) precedes `queue_counters` (`FOR UPDATE`) to eliminate first-of-day gap-lock deadlocks.
- Audit history must be preserved in `audit_logs`.

## Tables

### `schema_migrations` (managed by `server/src/db/migrate.js`)
- `id` (`BIGINT UNSIGNED PK AUTO_INCREMENT`), `filename` (`VARCHAR(255) UNIQUE`), `applied_at` (`TIMESTAMP`).

### `branches` (`002_stabilization.sql`)
- `id` (`BIGINT UNSIGNED PK AUTO_INCREMENT`) — Branch `1` (`MAIN`) seeded as initial primary branch.
- `code` (`VARCHAR(16) UNIQUE`), `name` (`VARCHAR(150)`), `timezone` (`VARCHAR(64) DEFAULT 'UTC'`, validated IANA zone), `is_active` (`TINYINT(1) DEFAULT 1`), `created_at`, `updated_at`.

### `departments`
- `id` (`BIGINT UNSIGNED PK AUTO_INCREMENT`), `branch_id` (`BIGINT UNSIGNED NOT NULL` in `002_stabilization.sql`, FK -> `branches.id`)
- `code` (`VARCHAR(16)`), `name` (`VARCHAR(120)`), `is_active` (`TINYINT(1) DEFAULT 1`), `created_at`, `updated_at`
- Unique Keys (`002`): `uq_departments_id_branch (id, branch_id)`, `uq_departments_branch_code (branch_id, code)` (replaces `uq_departments_code`).

### `staff_users`
- `id` (`BIGINT UNSIGNED PK AUTO_INCREMENT`), `branch_id` (`BIGINT UNSIGNED NOT NULL` in `002_stabilization.sql`, FK -> `branches.id`)
- `full_name`, `email` (`UNIQUE`), `password_hash`, `role` (`ENUM('admin', 'receptionist', 'doctor')`), `department_id` (`NULL`, FK -> `departments.id`), `is_active`, `token_version` (`INT UNSIGNED NOT NULL DEFAULT 1` in `003_workstream2_auth.sql`), `created_at`, `updated_at`
- Indexes: `idx_staff_users_role_dept (role, department_id)`, `idx_staff_users_branch_role (branch_id, role, is_active)` (`002`).

### `queue_counters`
- `branch_id` (`BIGINT UNSIGNED NOT NULL` in `002_stabilization.sql`), `department_id` (`BIGINT UNSIGNED` PK part 1), `queue_date` (`DATE` PK part 2), `last_seq` (`INT UNSIGNED DEFAULT 0`), `updated_at`
- Indexes & FKs (`002`): `idx_queue_counters_branch_date (branch_id, queue_date)`, `fk_queue_counters_branch`, composite `fk_queue_counters_dept_branch (department_id, branch_id) -> departments(id, branch_id)`.

### `tokens`
- `id` (`BIGINT UNSIGNED PK AUTO_INCREMENT`), `branch_id` (`BIGINT UNSIGNED NOT NULL` in `002_stabilization.sql`), `department_id`, `queue_date`, `sequence_number`, `token_number`, `patient_name`, `patient_phone` (**never exposed publicly**), `priority`, `status`, `assigned_doctor_id`, `called_at`, `started_at`, `completed_at`, `notes`, `created_by`, `created_at`, `updated_at`
- Unique Keys (`002`): `uq_tokens_dept_date_seq (department_id, queue_date, sequence_number)`, `uq_tokens_branch_date_number (branch_id, queue_date, token_number)` (replaces `uq_tokens_date_number`).
- Indexes & FKs (`002`): `idx_tokens_queue_lookup`, `idx_tokens_patient_phone`, `idx_tokens_branch_date_status (branch_id, queue_date, status)`, `fk_tokens_branch`, composite `fk_tokens_dept_branch (department_id, branch_id) -> departments(id, branch_id)`.

### `audit_logs`
- `id` (`BIGINT UNSIGNED PK AUTO_INCREMENT`), `branch_id` (`BIGINT UNSIGNED NULL` in `002_stabilization.sql`, FK -> `branches.id`), `actor_user_id`, `actor_role`, `action`, `entity_type`, `entity_id`, `metadata` (`JSON`), `ip_address`, `created_at`
- Indexes: `idx_audit_logs_entity`, `idx_audit_logs_created_at`, `idx_audit_logs_branch_time (branch_id, created_at)` (`002`).

## Migration History
- `001_initial_schema.sql` — Applied 2026-12-08 (`departments`: 4, `staff_users`: 1, `queue_counters`: 2, `tokens`: 2, `audit_logs`: 12).
- `002_stabilization.sql` — Applied 2026-12-11 (`15:32:19`, pre-002 backup at `C:\Project\Mediqueue\backups\mediqueue_pre_002_2026-12-11.sql`; Branch `1` `MAIN` configured to `Asia/Kolkata`; all legacy records preserved).
- `003_workstream2_auth.sql` — Applied 2026-12-11 (`15:48:51`, `staff_users.token_version INT UNSIGNED NOT NULL DEFAULT 1`, `id = 1` at `token_version = 1`; verified on isolated test DB and read-only live DB).
- **Post-003 Verified Checkpoint (2026-12-11 `16:14:18`):** Full `mysqldump` backup created at `C:\Project\Mediqueue\backups\mediqueue_post_003_2026-12-11_16-14-18.sql` (`16338` bytes) and restore-validated in isolated temporary `mediqueue_backup_verify` (`branches`: 1, `departments`: 4, `staff_users`: 1, `queue_counters`: 2, `tokens`: 3, `audit_logs`: 20).
