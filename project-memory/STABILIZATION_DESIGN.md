# Stabilization Design — Final Architecture (Pre-Implementation)

**Date:** 2026-12-11  
**Role:** Senior Backend Architect  
**Scope:** Existing-system stabilization only (Fixes 1–5). Excludes patient identity (`patients`), appointment booking, clinical consultation (`visits`), and doctor schedule/availability UI modules.

---

## Final Architectural Invariants (Zero Contradictions)
1. **Doctor ID Consistency:**
   - `staff_users.id` is strictly the authenticated staff identity (`req.user.id`).
   - `doctor_profiles.id` is strictly the doctor identity (`AUTO_INCREMENT` surrogate PK; `staff_user_id` is `UNIQUE FK -> staff_users.id`).
   - `tokens.assigned_doctor_id` references `doctor_profiles.id` (never `staff_users.id`).
   - `resolveDoctorAccount(staffUserId, branchId)` resolves `doctor_profiles.id`; every doctor queue query, `call-next`, status update, and ownership check uses `doctor_profiles.id` and **never** compares `assigned_doctor_id` directly with `req.user.id`.
2. **Backend-Controlled Branch Context:**
   - Branch `1` (`DEFAULT_BRANCH_CODE='MAIN'`) is the default **only** for unauthenticated public requests that omit an explicit branch selector in the initial single-branch deployment.
   - Authenticated staff requests derive `branchId` solely from the DB-verified `staff_users.branch_id` (`authenticate`), rejecting any cross-branch attempt (`403`/`404`).
   - Public REST endpoints and Socket.IO connections resolve and validate the requested (or default configured) active branch through `resolvePublicBranchContext()`, preventing cross-branch token lookup, tracking, assignment, and Socket.IO subscriptions.

---

## Recommended Implementation Order
1. **Branch Isolation, `doctor_profiles` Identity Schema & Hospital-Local Queue Dates (`002_stabilization.sql` + `env.js`)**
2. **DB-Backed JWT Revocation & Branch Context Enforcement (`auth.js` + `auth.service.js`)**
3. **Doctor Identity Resolution, Multi-Doctor Isolation & Token Status Authorization Matrix (`token.service.js` + `department.service.js`)**
4. **Branch-Scoped Socket.IO Room Subscription & Unsubscribe Fix (`socket/index.js`)**
5. **Real-MySQL Integration & Playwright E2E Suites (`STABILIZATION_TEST_PLAN.md`)**

---

## Fix 1: Complete Branch Isolation & Hospital-Local Queue Dates

### Branch Ownership & Composite Relational Integrity
- **`branches` (New Table):** `id` (`BIGINT UNSIGNED PK AUTO_INCREMENT`), `code` (`VARCHAR(16) UNIQUE`), `name`, `timezone` (validated IANA string), `is_active`, timestamps. Seeded with Branch `1` (`code = DEFAULT_BRANCH_CODE`, initially `'MAIN'`).
- **`departments`:** Adds `branch_id BIGINT UNSIGNED NOT NULL` (`FK -> branches.id`), `assignment_mode ENUM('single_doctor', 'multi_doctor') NOT NULL DEFAULT 'single_doctor'`, `uq_departments_branch_code (branch_id, code)` (replaces `uq_departments_code`), and `uq_departments_id_branch (id, branch_id)`.
- **`staff_users`:** Adds `branch_id BIGINT UNSIGNED NOT NULL` (`FK -> branches.id`), `token_version INT UNSIGNED NOT NULL DEFAULT 1`, and `idx_staff_users_branch_role (branch_id, role, is_active)`.
- **`doctor_profiles` (Minimal Identity Table in Stabilization):**
  - `id BIGINT UNSIGNED PK AUTO_INCREMENT` (canonical doctor identity)
  - `staff_user_id BIGINT UNSIGNED NOT NULL UNIQUE` (`FK -> staff_users.id ON DELETE CASCADE`)
  - `branch_id BIGINT UNSIGNED NOT NULL` (`FK -> branches.id`)
  - `department_id BIGINT UNSIGNED NULL` (composite `FK (department_id, branch_id) -> departments (id, branch_id)` ensuring branch consistency)
  - `is_active TINYINT(1) NOT NULL DEFAULT 1`, timestamps
  - `UNIQUE KEY uq_doctor_profiles_id_dept_branch (id, department_id, branch_id)`
- **`queue_counters`:** Adds `branch_id BIGINT UNSIGNED NOT NULL` with composite `FK (department_id, branch_id) -> departments (id, branch_id)`.
- **`tokens` (Direct `branch_id` + `doctor_profiles.id` FK):**
  - Adds `branch_id BIGINT UNSIGNED NOT NULL` directly so MySQL enforces `uq_tokens_branch_date_number (branch_id, queue_date, token_number)` (replaces `uq_tokens_date_number`) and composite `FK (department_id, branch_id) -> departments (id, branch_id)`.
  - Replaces `fk_tokens_assigned_doctor (staff_users.id)` with `fk_tokens_assigned_doctor_profile (assigned_doctor_id) REFERENCES doctor_profiles(id) ON DELETE SET NULL ON UPDATE CASCADE`.
- **`audit_logs`:** Adds `branch_id BIGINT UNSIGNED NULL` (`FK -> branches.id`) and `idx_audit_logs_branch_time (branch_id, created_at DESC)`.

### Safe Migration Strategy for Existing Records (`002_stabilization.sql`)
After taking a pre-migration MySQL dump:
1. Create `branches` and insert Branch `1` (`id = 1`, `code = 'MAIN'`, `name = 'Main Hospital'`, `timezone = 'UTC'`, updated on seed/boot from `HOSPITAL_TIMEZONE`).
2. Create `doctor_profiles` and backfill one row for every existing `staff_users` row with `role = 'doctor'` (copying `branch_id = 1`, `department_id`).
3. Add nullable `branch_id` to `departments`, `staff_users`, `queue_counters`, `tokens`, and `audit_logs`; backfill `SET branch_id = 1 WHERE branch_id IS NULL`.
4. Modify `branch_id` to `NOT NULL` on `departments`, `staff_users`, `queue_counters`, and `tokens`.
5. Remap any existing non-null `tokens.assigned_doctor_id` from `staff_users.id` to `doctor_profiles.id` via `INNER JOIN doctor_profiles dp ON dp.staff_user_id = t.assigned_doctor_id`.
6. Drop `uq_departments_code`, `uq_tokens_date_number`, and `fk_tokens_assigned_doctor`; add `uq_departments_id_branch`, `uq_departments_branch_code`, `uq_tokens_branch_date_number`, `idx_tokens_dept_doc_queue`, and all composite `(department_id, branch_id)` + `doctor_profiles(id)` foreign keys.

### Backend-Controlled Branch Context & Timezone Handling
- **Staff Requests:** `authenticate` loads `staff_users.branch_id` and verifies `branches.is_active = 1`. Every staff endpoint (`listDepartments`, `listStaffUsers`, `issueToken`, `callNextToken`, `updateTokenStatus`, `listStaffTokens`, `listAuditLogs`) derives `branchId` from `req.user.branchId`. Any client-supplied `branchId` that differs from `req.user.branchId` is rejected with `403 ForbiddenError` (never trusted).
- **Public Requests (`resolvePublicBranchContext`):**
  - `GET /api/departments`, `GET /api/queues/public`, and `GET /api/tokens/track` accept optional `branchCode` or `branchId`.
  - When omitted (initial single-branch mode), `resolvePublicBranchContext` resolves the configured `DEFAULT_BRANCH_CODE` active branch from `branches`.
  - When provided, `resolvePublicBranchContext` queries `branches WHERE (id = ? OR code = ?) AND is_active = 1 LIMIT 1`, throwing `404 NotFoundError` if invalid or inactive.
  - All public queries (`listDepartments`, `listPublicQueues`, `trackPublicToken`) filter strictly by `branch_id = resolvedBranch.id`, preventing cross-branch token tracking or leakage.
- **IANA Timezone & Single Timestamp:**
  - `server/src/config/env.js` validates `HOSPITAL_TIMEZONE` and `DEFAULT_BRANCH_CODE` at startup via `Intl.DateTimeFormat(undefined, { timeZone })`.
  - `issueToken` captures `const now = nowProvider()` **once** at transaction entry and computes `queueDate = formatQueueDate(now, branch.timezone)` once via `Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })` for `queue_counters`, `tokens`, and `audit_logs`. Midnight resets happen cleanly at `00:00:00` in the branch's local timezone.

---

## Fix 2: DB-Backed JWT Revocation (Zero Caching in Phase 1)

### Exact Proposed Behavior
- `staff_users.token_version` (`INT UNSIGNED NOT NULL DEFAULT 1`) is embedded in JWTs as `tv`.
- **No caching in Phase 1:** On every authenticated request, `authenticate` (`createAuthenticate({ findStaffAuthState })`) verifies JWT signature/expiry, validates numeric `payload.tv`, and runs a direct `PRIMARY KEY (id)` MySQL query joining `branches`:
  `SELECT u.id, u.branch_id, u.role, u.department_id, u.is_active, u.token_version, b.is_active AS branch_is_active FROM staff_users u INNER JOIN branches b ON b.id = u.branch_id WHERE u.id = ? LIMIT 1`
- Reject with `401 UnauthorizedError` if missing or `Number(u.token_version) !== Number(payload.tv)`.
- Reject with `403 ForbiddenError` if `!u.is_active` or `!b.is_active`.
- Populate `req.user` (`id`, `branchId`, `role`, `departmentId`) from the authoritative DB row.
- **Logout, Logout-All & Admin Revocation:**
  - `POST /api/auth/logout` (`authenticate`): Audits `STAFF_LOGOUT`; client clears `sessionStorage`.
  - `POST /api/auth/logout-all` (`authenticate`): Executes `UPDATE staff_users SET token_version = token_version + 1 WHERE id = ?` inside `withTransaction` and audits `STAFF_LOGOUT_ALL`, invalidating all active JWTs for that user immediately.
  - `POST /api/staff/:id/revoke-tokens` (`authenticate`, `authorize('admin')`, branch-scoped): Increments `token_version = token_version + 1` for the target branch staff user and audits `STAFF_TOKENS_REVOKED`.
- **Deactivation & Password Change Invalidation:**
  - `updateStaffActiveStatus` (`isActive: false`) atomically sets `is_active = 0` AND increments `token_version = token_version + 1` inside `withTransaction`.
  - Password changes (`POST /api/auth/change-password`) or admin password resets (`PATCH /api/staff/:id/password`) MUST increment `token_version = token_version + 1` inside the same transaction.

---

## Fix 3: Doctor Identity Consistency & Multi-Doctor Queue Isolation

### Canonical Identity Resolution (`resolveDoctorAccount`)
- `req.user.id` is `staff_users.id`. `tokens.assigned_doctor_id` is `doctor_profiles.id`.
- `resolveDoctorAccount(staffUserId, branchId, connection)` queries:
  ```sql
  SELECT dp.id AS doctorProfileId, dp.staff_user_id AS staffUserId,
         dp.branch_id AS branchId, dp.department_id AS departmentId
    FROM doctor_profiles dp
    INNER JOIN staff_users su ON su.id = dp.staff_user_id
   WHERE dp.staff_user_id = ?
     AND dp.branch_id = ?
     AND su.role = 'doctor'
     AND su.is_active = 1
     AND dp.is_active = 1
   LIMIT 1
  ```
- **Invariant:** Every doctor-specific queue query (`listStaffTokens`), `callNextToken`, `updateTokenStatus` ownership check, and auto-assignment (`called`/`in_consultation`) compares `tokens.assigned_doctor_id` strictly against `doctorAccount.doctorProfileId` (`doctor_profiles.id`)—**never** `req.user.id`.
- When `auth.service.js` `createStaffUser` creates a `role = 'doctor'` account, it creates the linked `doctor_profiles` row inside the same `withTransaction`.

### Single-Doctor vs. Multi-Doctor Department Behavior
- **`single_doctor` department:**
  - `callNextToken` by a doctor (resolved to `doctorProfileId` in that `branchId` + `departmentId`) locks waiting tokens matching `(assigned_doctor_id IS NULL OR assigned_doctor_id = ?)`, preserving department pooling while blocking theft of tokens explicitly assigned to another doctor profile.
  - Receptionist/admin `call-next` may omit `doctorId` (pulls department waiting queue) or supply `doctorId` (`doctor_profiles.id`).
- **`multi_doctor` department:**
  - `callNextToken` by a doctor strictly locks `WHERE branch_id = ? AND department_id = ? AND queue_date = ? AND status = 'waiting' AND assigned_doctor_id = ?` (`doctorProfileId`). Unassigned tokens or tokens assigned to another `doctor_profiles.id` cannot be pulled.
  - `callNextToken` by `receptionist`/`admin` in a `multi_doctor` department **requires** `doctorId` (`doctor_profiles.id`), validated against active `doctor_profiles` in the same `branch_id` and `department_id`.
- **Receptionist Doctor Assignment Validation:**
  - Whenever `assignedDoctorId` (`doctor_profiles.id`) is supplied on `POST /api/tokens`, `PATCH /api/tokens/:id/status`, or `PATCH /api/tokens/:id/reassign`, validate `dp.id = ? AND dp.branch_id = tokenBranchId AND dp.department_id = tokenDepartmentId AND dp.is_active = 1 AND su.role = 'doctor' AND su.is_active = 1` (rejecting inactive, non-doctor, cross-department, or cross-branch profiles).
  - `GET /api/departments/:id/doctors` (authenticated, branch-scoped) returns `{ doctors: [{ id: dp.id, staffUserId: dp.staff_user_id, fullName: su.full_name, departmentId: dp.department_id, branchId: dp.branch_id }] }`.

---

## Fix 4: Backend-Enforced Token Status & Reassignment Authorization Matrix

| Action / Transition | `admin` | `receptionist` | `doctor` | Backend Guardrails (`token.service.js` inside `withTransaction`) |
| --- | :---: | :---: | :---: | :--- |
| Issue token (`-> waiting`) | Yes | Yes | **No (`403`)** | Staff `branchId` match; optional `assignedDoctorId` validated as active `doctor_profiles.id` in same `branch_id` + `department_id` |
| `call-next` (`waiting -> called`) | Yes | Yes | Yes | Doctor resolves `doctorProfileId`: `multi_doctor` requires `assigned_doctor_id = doctorProfileId`; `single_doctor` allows `NULL` or `doctorProfileId`. Receptionist/Admin in `multi_doctor` must pass `doctorId` (`doctor_profiles.id`) |
| `waiting -> called` (`PATCH /:id/status`) | Yes | Yes | Yes | Same `branch_id`, `department_id`, and `doctorProfileId` ownership guard |
| `waiting -> skipped` | Yes | Yes | Yes | Doctor: own `doctorProfileId` (or `single_doctor` unassigned) |
| `waiting -> cancelled` | Yes | Yes | **No (`403`)** | Receptionist/Admin only |
| `called -> in_consultation` | Yes | **No (`403`)** | Yes | Doctor must own token via `doctorProfileId` (or `single_doctor` unassigned -> sets `assigned_doctor_id = doctorProfileId`) |
| `called -> skipped` | Yes | Yes | Yes | Doctor: own `doctorProfileId` only |
| `called -> waiting` | Yes | Yes | **No (`403`)** | Receptionist/Admin only |
| `called -> cancelled` | Yes | Yes | **No (`403`)** | Receptionist/Admin only |
| `in_consultation -> completed` | Yes | **No (`403`)** | Yes | Doctor must own token via `doctorProfileId` |
| `in_consultation -> cancelled` | Yes | Yes | **No (`403`)** | Administrative cancellation only |
| `skipped -> waiting` (Re-queue) | Yes | Yes | **No (`403`)** | Receptionist/Admin only |
| `skipped -> called` | Yes | Yes | Yes | Doctor: own `doctorProfileId` (or `single_doctor` unassigned) |
| `skipped -> cancelled` | Yes | Yes | **No (`403`)** | Receptionist/Admin only |
| Reassign doctor (`assignedDoctorId` / `PATCH /:id/reassign`) | Yes | Yes | **No (`403`)** | Doctors forbidden; target `doctor_profiles.id` must be active in same `branch_id` + `department_id`; rejects `completed`/`cancelled`; logs `TOKEN_REASSIGNED` |
| `completed -> *` / `cancelled -> *` | **No (`409`)** | **No (`409`)** | **No (`409`)** | Terminal states immutable |

---

## Fix 5: Branch-Scoped Socket.IO Rooms & Transaction Safety

### Branch-Scoped Socket.IO Room Model (`server/src/socket/index.js`)
- **No cross-branch global `queue:all` room:** Every public room is prefixed by validated `branchId`:
  - Global branch room: `branch:${branchId}:all`
  - Department room: `branch:${branchId}:department:${departmentId}`
- **Handshake Branch Validation:** On `connection`, resolve & validate `socket.handshake.auth?.branchCode || socket.handshake.query?.branchCode || socket.handshake.query?.branchId` via `resolvePublicBranchContext()` (defaulting to `DEFAULT_BRANCH_CODE` only if omitted; disconnecting with error if invalid/inactive). Store `socket.data.branchId` and join `branch:${branchId}:all`.
- **`queue:subscribe(departmentId)`:** Validate `departmentId` belongs to `socket.data.branchId` (`SELECT id FROM departments WHERE id = ? AND branch_id = ? AND is_active = 1`); ignore/reject cross-branch IDs; leave `branch:${branchId}:all` and join `branch:${branchId}:department:${departmentId}`.
- **`queue:unsubscribe(departmentId)`:** Leave `branch:${branchId}:department:${departmentId}`; if no `branch:${branchId}:department:*` rooms remain on `socket.rooms`, rejoin `branch:${branchId}:all`.
- **`queue:subscribe_all`:** Leave all `branch:${branchId}:department:*` rooms and rejoin `branch:${branchId}:all`.
- **`emitPublicQueueUpdate(eventName, payload)`:** Requires committed `branchId` (and `departmentId`), sanitizes via `sanitizePublicQueuePayload`, and emits strictly to `[branch:${branchId}:department:${departmentId}, branch:${branchId}:all]`.

### Canonical InnoDB Lock Ordering & Rollback Guarantees
1. `branches` (read / `LOCK IN SHARE MODE`)
2. `departments` (read / `FOR UPDATE` on department mutations)
3. `staff_users` (`FOR UPDATE` on staff/revocation updates, ascending `id`)
4. `doctor_profiles` (read / `FOR UPDATE` on profile assignment validation, ascending `id`)
5. `queue_counters` (`FOR UPDATE` keyed by `(department_id, queue_date)`)
6. `tokens` (`FOR UPDATE` keyed by `id` or queue lookup, ascending `id`)
7. `audit_logs` (append-only `INSERT`)

- `withTransaction` rolls back cleanly on any error; `emitPublicQueueUpdate` runs **only after** commit.
- On `ER_LOCK_DEADLOCK` (`1213`), retry `issueToken` / `callNextToken` up to 2 times with 15–40 ms jitter before surfacing `503`/`409`.
