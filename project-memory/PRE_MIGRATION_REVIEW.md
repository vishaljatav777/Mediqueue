# Final Pre-Migration Safety Review — `002_stabilization.sql`

**Date:** 2026-12-11  
**Reviewer Role:** Senior Database Reliability Engineer  
**Target Migration:** `server/migrations/002_stabilization.sql` (Workstream 1: Branch Foundation & Hospital-Local Queue Dates)  
**Live DB Inspected:** Read-only against local MySQL (`schema_migrations` currently has only `001_initial_schema.sql`).

---

## Live Database & Runtime Observations (Read-Only)
1. **Partial State Detected on Live DB:**
   - `branches` already exists with 1 row (`id = 1, code = 'MAIN', name = 'Main Hospital', timezone = 'UTC', is_active = 1`).
   - `departments` (`4` rows: `GEN`, `CARD`, `PED`, `ORTH` with `ORTH` `is_active = 0`) and `queue_counters` (`2` rows) already have `branch_id BIGINT UNSIGNED DEFAULT NULL` with all values currently `NULL`.
   - `staff_users` (`1` row), `tokens` (`2` rows: `GEN-001` cancelled, `ORTH-001` waiting on `2026-12-11`), and `audit_logs` (`12` rows) do **not** yet have `branch_id`.
   - Zero orphan rows exist (`orphanTokens = 0`, `orphanStaff = 0`, `orphanAudit = 0`).
2. **Environment Configuration:**
   - `server/.env` explicitly sets `DEFAULT_BRANCH_CODE=MAIN` and `HOSPITAL_TIMEZONE=UTC`.
3. **Live Running Server State (`http://localhost:5000`):**
   - `node --watch` reloaded Workstream 1 code onto port `5000` while `002_stabilization.sql` is still unapplied: `GET /api/health` returns `200 OK`, while `GET /api/departments` returns `{"departments":[]}` (because `departments.branch_id` is currently `NULL`), and auth/token routes fail until `002_stabilization.sql` completes.

---

## Verification Results

### 1. Migration Completeness — **PASS**
- Inspected all 243 lines of `server/migrations/002_stabilization.sql`.
- **Nullability Policy:**
  - `departments.branch_id`: `BIGINT UNSIGNED NOT NULL` (backfilled `1`).
  - `staff_users.branch_id`: `BIGINT UNSIGNED NOT NULL` (backfilled `1`).
  - `queue_counters.branch_id`: `BIGINT UNSIGNED NOT NULL` (backfilled from `departments.branch_id`, fallback `1`).
  - `tokens.branch_id`: `BIGINT UNSIGNED NOT NULL` (backfilled from `departments.branch_id`, fallback `1`).
  - `audit_logs.branch_id`: `BIGINT UNSIGNED NULL` (intentionally nullable for system-level fallback; existing rows backfilled to `1`).
- **Foreign Keys & Composite Constraints:**
  - Branch FKs added on all 5 tables (`fk_departments_branch`, `fk_staff_users_branch`, `fk_queue_counters_branch`, `fk_tokens_branch` with `ON DELETE RESTRICT`; `fk_audit_logs_branch` with `ON DELETE SET NULL`).
  - Composite FKs `fk_queue_counters_dept_branch` and `fk_tokens_dept_branch` reference `departments (id, branch_id)` via `uq_departments_id_branch`.
- **Unique Indexes & Existing Index Preservation:**
  - Replaces `uq_departments_code` -> `uq_departments_branch_code (branch_id, code)` and `uq_tokens_date_number` -> `uq_tokens_branch_date_number (branch_id, queue_date, token_number)`.
  - Preserves all existing PKs, `uq_staff_users_email`, `uq_tokens_dept_date_seq`, `idx_tokens_queue_lookup`, `idx_tokens_patient_phone`, `idx_staff_users_role_dept`, and `audit_logs` indexes while adding branch-scoped indexes.
- **Partial-Failure & Re-Execution Safety:**
  - Every `ADD COLUMN`, `MODIFY COLUMN`, `DROP INDEX`, `ADD INDEX`, and `ADD CONSTRAINT` is guarded via `INFORMATION_SCHEMA` `PREPARE/EXECUTE/DEALLOCATE` checks; `CREATE TABLE IF NOT EXISTS branches` and `INSERT IGNORE` handle existing Branch `1` and existing `NULL` `branch_id` columns on `departments`/`queue_counters` cleanly. Zero `DROP TABLE` or `TRUNCATE` statements exist.

### 2. Existing Data Safety — **PASS**
- Every existing row (`4` departments including `ORTH` `is_active = 0`, `1` admin user, `2` `queue_counters`, `2` `tokens`, `12` `audit_logs`) is preserved with exact IDs, `token_number`, `queue_date`, `sequence_number`, `password_hash`, and `department_id`, and assigned to Branch `1`.
- `audit_logs` rows receive `branch_id = 1`, matching `audit.controller.js` (`branchId: req.user.branchId ?? 1`).

### 3. Transaction Safety — **PASS**
- `withTransaction` (`server/src/config/db.js:40-67`) executes `connection.rollback()` before retrying `ER_LOCK_DEADLOCK` (`errno === 1213`, max 2 retries with 15–40 ms jitter). Because `issueToken`, `callNextToken`, and `updateTokenStatus` perform only SQL writes inside `work(connection)`, retries cannot duplicate `tokens` or `audit_logs`.
- `emitPublicQueueUpdate` executes strictly after `withTransaction` commits (`token.service.js:288, 356, 405`).
- `issueToken` acquires `FOR UPDATE OF d` on `departments` before touching `queue_counters`, preventing InnoDB first-of-day gap-lock deadlocks without inverting lock order in `callNextToken` or `updateTokenStatus`.

### 4. Timezone Safety — **PASS**
- `server/.env` explicitly configures `HOSPITAL_TIMEZONE=UTC` and `DEFAULT_BRANCH_CODE=MAIN`, matching live `branches` row `1` (`code = 'MAIN'`, `timezone = 'UTC'`) and existing `2026-12-11` token rows deterministically.
- **Cutover Risk:** Changing Branch `1`'s timezone from `'UTC'` to a non-UTC zone (e.g., `'Asia/Kolkata'`) during the `00:00 UTC .. local midnight` window shifts `queue_date` mid-shift. If a non-UTC hospital timezone is desired later, update `branches.timezone` and `HOSPITAL_TIMEZONE` together outside that overlap window.

### 5. Runtime Compatibility — **FAIL (Pre-Migration) / PASS (Post-Migration)**
- **Pre-Migration Status:** Currently **incompatible** while `002_stabilization.sql` is unapplied, because Workstream 1 code already runs on port `5000` and queries `branches` and `branch_id` columns (`auth.service.js`, `branch.service.js`, `department.service.js`, `token.service.js`, `audit.service.js`).
- **Post-Migration Status:** Applying `002_stabilization.sql` resolves the partial DB state (`departments.branch_id = NULL` -> `1`, `branches` populated, missing `branch_id` columns/FKs added) and restores full compatibility for startup, staff login, public queue, token tracking, and token issuance.

---

## Critical Blockers
1. **Unapplied Migration vs. Reloaded Server Code:** The live server on port `5000` is currently running Workstream 1 code against an unmigrated/half-migrated database (`GET /api/departments` returns `[]`; login/token/public-queue endpoints will error until `002_stabilization.sql` is applied).
2. **Pre-Migration Backup Required:** Because MySQL DDL commits implicitly on each `ALTER TABLE`, a full `mysqldump` backup must be taken immediately before running `npm --prefix server run migrate`.

---

## Exact Backup, Migration, and Rollback/Recovery Commands

### 1. Backup (Run First)
```powershell
mysqldump -h 127.0.0.1 -P 3306 -u <DB_USER> -p --single-transaction --routines --triggers <DB_NAME> > C:\Project\Mediqueue\mediqueue_pre_002_backup.sql
```

### 2. Apply Migration
```powershell
npm --prefix server run migrate
```

### 3. Post-Migration Verification (Read-Only Checks)
```powershell
Invoke-RestMethod http://localhost:5000/api/health
Invoke-RestMethod http://localhost:5000/api/departments
Invoke-RestMethod http://localhost:5000/api/queues/public
```

### 4. Rollback / Recovery (If Migration Fails or Rollback Is Required)
1. Stop the backend server process on port `5000` (`Stop-Process -Id <PID>`).
2. If only `002_stabilization.sql` failed mid-way: inspect the error, fix, and re-run `npm --prefix server run migrate` (safe due to `INFORMATION_SCHEMA` guards).
3. To restore completely to pre-002 schema & data:
   ```powershell
   mysql -h 127.0.0.1 -P 3306 -u <DB_USER> -p -e "DROP DATABASE <DB_NAME>; CREATE DATABASE <DB_NAME> CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
   mysql -h 127.0.0.1 -P 3306 -u <DB_USER> -p <DB_NAME> < C:\Project\Mediqueue\mediqueue_pre_002_backup.sql
   ```
   *(If reverting code to pre-Workstream 1 as well, check out commit `7dd704f` before starting the server.)*

---

## Final Recommendation
**SAFE TO APPLY** — `002_stabilization.sql` is non-destructive, preserves all existing records in Branch `1`, safely completes the partial `branch_id` state already present on live `departments` and `queue_counters`, and resolves the currently broken live runtime compatibility immediately after taking the `mysqldump` backup above.

*(Verify whether `'UTC'` is your intended hospital timezone or if you plan to change `HOSPITAL_TIMEZONE` after migration outside the UTC/local-midnight overlap window.)*
