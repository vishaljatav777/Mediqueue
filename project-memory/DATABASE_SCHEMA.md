# Database Schema

> **Status:** Live local MySQL 8.0 database `mediqueue` remains at migration `004` (`001_initial_schema.sql`, `002_stabilization.sql`, `003_workstream2_auth.sql`, and `004_workstream3_doctors.sql` recorded in `schema_migrations`). Migration `005_workstream3_assignment.sql` (Milestone 3B) is authored and verified in isolated MySQL, **not yet applied to live `mediqueue`**.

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
- `code` (`VARCHAR(16)`), `name` (`VARCHAR(120)`), `assignment_mode` (`ENUM('single_doctor', 'multi_doctor') NOT NULL DEFAULT 'single_doctor'` in `004_workstream3_doctors.sql`), `is_active` (`TINYINT(1) DEFAULT 1`), `created_at`, `updated_at`
- Unique Keys (`002`, `005`): `uq_departments_id_branch (id, branch_id)`, `uq_departments_branch_code (branch_id, code)`. Also on `staff_users` (`005`): `uq_staff_users_id_branch (id, branch_id)`.

### `doctor_profiles` (`004_workstream3_doctors.sql`)
- `id` (`BIGINT UNSIGNED PK AUTO_INCREMENT`, canonical doctor identifier != `staff_users.id`), `staff_user_id` (`BIGINT UNSIGNED UNIQUE NOT NULL`, `FK -> staff_users(id) ON DELETE RESTRICT`), `branch_id` (`BIGINT UNSIGNED NOT NULL`, `FK -> branches(id) ON DELETE RESTRICT`), `department_id` (`BIGINT UNSIGNED NULL`, composite `FK -> departments(id, branch_id) ON DELETE RESTRICT`), `specialization`, `qualification`, `room_number`, `availability_status` (`ENUM('available', 'busy', 'on_break', 'off_duty', 'unavailable') DEFAULT 'off_duty'`), `availability_reason`, `availability_updated_at`, `is_accepting_walk_ins`, `is_active`, timestamps.
- Unique Keys & Indexes: `uq_doctor_profiles_staff`, `uq_doctor_profiles_id_branch`, `uq_doctor_profiles_id_dept_branch`, `idx_doctor_profiles_dept_avail`.

### `staff_users`
- `id` (`BIGINT UNSIGNED PK AUTO_INCREMENT`), `branch_id` (`BIGINT UNSIGNED NOT NULL` in `002_stabilization.sql`, FK -> `branches.id`)
- `full_name`, `email` (`UNIQUE`), `password_hash`, `role` (`ENUM('admin', 'receptionist', 'doctor')`), `department_id` (`NULL`, FK -> `departments.id`), `is_active`, `token_version` (`INT UNSIGNED NOT NULL DEFAULT 1` in `003_workstream2_auth.sql`), `created_at`, `updated_at`
- Indexes: `idx_staff_users_role_dept (role, department_id)`, `idx_staff_users_branch_role (branch_id, role, is_active)` (`002`).

### `queue_counters`
- `branch_id` (`BIGINT UNSIGNED NOT NULL` in `002_stabilization.sql`), `department_id` (`BIGINT UNSIGNED` PK part 1), `queue_date` (`DATE` PK part 2), `last_seq` (`INT UNSIGNED DEFAULT 0`), `updated_at`
- Indexes & FKs (`002`): `idx_queue_counters_branch_date (branch_id, queue_date)`, `fk_queue_counters_branch`, composite `fk_queue_counters_dept_branch (department_id, branch_id) -> departments(id, branch_id)`.

### `tokens`
- `id` (`BIGINT UNSIGNED PK AUTO_INCREMENT`), `branch_id` (`BIGINT UNSIGNED NOT NULL` in `002_stabilization.sql`), `department_id`, `queue_date`, `sequence_number`, `token_number`, `patient_name`, `patient_phone` (**never exposed publicly**), `priority`, `status`, `assigned_doctor_id` (remapped in `004` to `doctor_profiles.id`), `preferred_doctor_id` (`NULL`, composite FK `fk_tokens_preferred_doc_dept_branch` in `005`), `assignment_source` (`ENUM('preferred','auto','manual','unassigned')` in `005`), `reassignment_required` (`004`), `reassignment_reason` (`004`), `called_at`, `started_at`, `completed_at`, `notes`, `created_by`, `created_at`, `updated_at`
- Unique Keys (`002`, `005`): `uq_tokens_dept_date_seq (department_id, queue_date, sequence_number)`, `uq_tokens_branch_date_number (branch_id, queue_date, token_number)`, `uq_tokens_id_dept_branch (id, department_id, branch_id)` (`005`).
- Indexes & FKs: `idx_tokens_queue_lookup`, `idx_tokens_patient_phone`, `idx_tokens_branch_date_status` (`002`), `idx_tokens_doc_dept_branch` / `idx_tokens_dept_doc_queue` / `idx_tokens_reassignment` (`004`), `idx_tokens_pref_doc_dept_branch` (`005`), `fk_tokens_branch`, composite `fk_tokens_dept_branch`, composite `fk_tokens_assigned_doc_dept_branch` (`004`, `ON DELETE RESTRICT`), composite `fk_tokens_preferred_doc_dept_branch` (`005`, `ON DELETE RESTRICT`).

### `token_reassignments` (`005_workstream3_assignment.sql`, pending live migration)
- `id` (`BIGINT UNSIGNED PK AUTO_INCREMENT`), `branch_id` (`NOT NULL`), `token_id` (`NOT NULL`), `department_id` (`NOT NULL`), `from_doctor_id` (`NULL`), `to_doctor_id` (`NOT NULL`), `reassigned_by` (`NOT NULL`), `reason` (`VARCHAR(255) NOT NULL`), `created_at`.
- Retention-safe `ON DELETE RESTRICT` composite FKs: `fk_token_reassignments_branch`, `fk_token_reassignments_token_dept_branch -> tokens(id, department_id, branch_id)`, `fk_token_reassignments_from_doc_dept_branch -> doctor_profiles(id, department_id, branch_id)`, `fk_token_reassignments_to_doc_dept_branch -> doctor_profiles(id, department_id, branch_id)`, `fk_token_reassignments_actor_branch -> staff_users(id, branch_id)`.

### `audit_logs`
- `id` (`BIGINT UNSIGNED PK AUTO_INCREMENT`), `branch_id` (`BIGINT UNSIGNED NULL` in `002_stabilization.sql`, FK -> `branches.id`), `actor_user_id`, `actor_role`, `action`, `entity_type`, `entity_id`, `metadata` (`JSON`), `ip_address`, `created_at`
- Indexes: `idx_audit_logs_entity`, `idx_audit_logs_created_at`, `idx_audit_logs_branch_time (branch_id, created_at)` (`002`).

## Migration History
- `001_initial_schema.sql` — Applied 2026-12-08 (`departments`: 4, `staff_users`: 1, `queue_counters`: 2, `tokens`: 2, `audit_logs`: 12).
- `002_stabilization.sql` — Applied 2026-12-11 (`15:32:19`, pre-002 backup at `C:\Project\Mediqueue\backups\mediqueue_pre_002_2026-12-11.sql`; Branch `1` `MAIN` configured to `Asia/Kolkata`; all legacy records preserved).
- `003_workstream2_auth.sql` — Applied 2026-12-11 (`15:48:51`, `staff_users.token_version INT UNSIGNED NOT NULL DEFAULT 1`, `id = 1` at `token_version = 1`; verified on isolated test DB and read-only live DB).
- **Post-003 Verified Checkpoint (2026-12-11 `16:14:18`):** Full `mysqldump` backup created at `C:\Project\Mediqueue\backups\mediqueue_post_003_2026-12-11_16-14-18.sql` (`16338` bytes) and restore-validated in isolated temporary `mediqueue_backup_verify` (`branches`: 1, `departments`: 4, `staff_users`: 1, `queue_counters`: 2, `tokens`: 3, `audit_logs`: 20).
- `004_workstream3_doctors.sql` — Applied 2026-12-18 (`11:14:03` IST, pre-004 backup at `C:\Project\Mediqueue\backups\mediqueue_pre_004_2026-12-18_11-06-55.sql` [16417 bytes], restore-verified & double-run rehearsed; `branches`: 1, `departments`: 4, `staff_users`: 1, `doctor_profiles`: 0, `tokens`: 3, `queue_counters`: 2, `audit_logs`: 21 preserved across migration).
- `005_workstream3_assignment.sql` — **Backup & Rehearsal Verified Only (2026-12-18 11:36 IST; NOT applied to live `mediqueue`):** Pre-005 full backup `C:\Project\Mediqueue\backups\mediqueue_pre_005_2026-12-18_11-36-00.sql` (`19602` bytes, `mysqldump` exit code `0`), restore-verified in `mediqueue_m3b_restore_verify_20261218` (`branches`: 1, `departments`: 4, `staff_users`: 1, `doctor_profiles`: 0, `queue_counters`: 2, `tokens`: 3, `audit_logs`: 22), double-run rehearsed in `mediqueue_m3b_rehearsal_20261218` (all 5 `token_reassignments` FKs + `fk_tokens_preferred_doc_dept_branch` `RESTRICT`, `uq_staff_users_id_branch`, `uq_tokens_id_dept_branch`, 4 `idx_*` indexes, `assignment_source` backfilled `unassigned` across existing tokens, `fkRejectedInvalidDoctor: true`, temp DBs dropped).
