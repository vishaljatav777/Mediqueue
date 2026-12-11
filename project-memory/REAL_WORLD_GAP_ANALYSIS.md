# Real-World Production Gap Analysis — MediQueue

**Audit Date:** 2026-12-11  
**Scope:** Full-stack production-readiness audit of `server/`, `client/`, `server/migrations/001_initial_schema.sql`, and automated tests against hospital requirements.

---

## Summary of Audited Areas & Evidence Baseline

| Area | Current Status | Key Evidence |
| --- | --- | --- |
| 1. Backend Architecture & API Routes | Working foundation (auth, staff, departments, tokens, public queue, audit) | `server/src/app.js`, `server/src/routes/*.js`, `server/src/services/*.js` |
| 2. Database Schema & Constraints | Normalized 5-table single-branch schema; missing patient/doctor/appointment/visit/branch entities | `server/migrations/001_initial_schema.sql` |
| 3. Auth, RBAC & Permissions | Staff JWT + `authorize(...roles)`; lacks mid-session deactivation check & patient auth | `server/src/middleware/auth.js`, `server/src/services/auth.service.js` |
| 4. Patient Identity Management | No `patients` table; raw name/phone duplicated on `tokens` | `001_initial_schema.sql` (`tokens`), `token.validator.js` |
| 5. Doctor Profiles & Availability | Doctors are generic `staff_users`; no schedules, rooms, or availability states | `001_initial_schema.sql` (`staff_users`), `auth.service.js` |
| 6. Token Generation & Hybrid Assignment | Transactional `queue_counters` works; lacks online booking, auto-assign, and manual reassignment UI | `server/src/services/token.service.js`, `StaffDashboardPage.jsx` |
| 7. Appointments & Check-In | Not implemented | No `appointments` table, API, or UI |
| 8. Consultation & Visit Lifecycle | Partial timestamps/notes on `tokens`; no `visits` encounter model | `001_initial_schema.sql` (`tokens`), `token.service.js` |
| 9. Socket.IO & Privacy | Public rooms allowlist-sanitized (PII-safe); lacks authenticated staff rooms & alerts | `server/src/socket/index.js`, `server/src/socket/sanitizer.js` |
| 10. Audit, Errors & Transactions | Strong `withTransaction` + `audit_logs` + centralized `errorHandler`; lacks UTC/branch tz & reassignment diffs | `server/src/config/db.js`, `audit.service.js`, `errorHandler.js` |
| 11. Frontend Pages & Workflows | Working Public Board, Staff Login, Staff/Admin Console; lacks patient booking, doctor workspace, reassignment UI | `client/src/pages/*.jsx`, `client/src/services/api.js` |
| 12. Automated Tests | 24/24 backend stubbed unit/route tests + 3/3 frontend Vitest/RTL tests pass; no live MySQL/Socket/E2E CI tests | `server/tests/*.test.js`, `client/tests/*.test.jsx` |

---

## Detailed Gap Analysis

### GAP-01: Single-Branch Schema & UTC Queue Date Reset Risk
- **Priority:** High
- **Current Implementation:**
  - `server/migrations/001_initial_schema.sql` defines `departments`, `staff_users`, `queue_counters`, `tokens`, and `audit_logs` without any `branch_id` foreign key.
  - `tokens` enforces `UNIQUE KEY uq_tokens_date_number (queue_date, token_number)` (`001_initial_schema.sql:61`), assuming global uniqueness of `GEN-001` across the entire database on a given day.
  - `formatUtcDate()` (`server/src/services/token.service.js:27-29`) computes `queue_date` using `new Date().toISOString().slice(0, 10)` (UTC), not hospital local time.
- **Missing Behavior:**
  - Cannot isolate queues, staff, or tokens across multiple hospital branches later without collisions.
  - In non-UTC hospitals (e.g., IST +05:30), daily token sequences reset at 05:30 AM local time instead of local midnight.
- **Recommended Solution:**
  - Introduce a `branches` table (`id`, `code`, `name`, `timezone`, `is_active`) seeded with a default primary branch (`id = 1`).
  - Scope `departments`, `staff_users`, `tokens`, `appointments`, `visits`, and `audit_logs` by `branch_id`, and compute `queue_date` using the branch's configured IANA `timezone`.
- **Database Impact:**
  - Add `branches` table; add nullable-then-backfilled `branch_id` FK columns to core tables; replace `uq_tokens_date_number (queue_date, token_number)` with `uq_tokens_branch_date_number (branch_id, queue_date, token_number)` and `uq_departments_branch_code (branch_id, code)`.
- **Backend API Impact:**
  - Propagate `branchId` context on public queries (`?branchId=` defaulting to primary active branch) and staff JWT/request scoping.
- **Frontend Impact:**
  - Optional branch selector on public/booking views once >1 active branch exists; invisible/defaulted for single-branch hospitals.
- **Security and Migration Risks:**
  - Migration must backfill `branch_id = 1` before adding `NOT NULL` + `FOREIGN KEY` constraints and swapping unique indexes so existing rows do not fail migration.

---

### GAP-02: Missing Patient Identity & Registration Model (`patients`)
- **Priority:** Critical
- **Current Implementation:**
  - `server/migrations/001_initial_schema.sql:47-48` stores `patient_name` and `patient_phone` directly on every row in `tokens`, indexed only by `idx_tokens_patient_phone`.
  - `issueTokenSchema` (`server/src/validators/token.validator.js:13-24`) accepts raw strings without linking to a persistent patient record.
- **Missing Behavior:**
  - No `patients` table, no unique patient identifier (MRN/UHID), no returning-patient lookup/deduplication, and no demographic fields (DOB/age, gender, optional email) needed for clinical visits and appointments.
- **Recommended Solution:**
  - Add a `patients` master table (`id`, `branch_id`, `mrn`, `full_name`, `phone`, `date_of_birth`, `gender`, `email`, `is_active`) and link `tokens.patient_id`, `appointments.patient_id`, and `visits.patient_id` via foreign keys.
  - Implement reception patient search/register + upsert-by-phone-and-name matching (explicitly resolved by receptionist when multiple family members share a phone number).
- **Database Impact:**
  - New `patients` table; add `patient_id` FK on `tokens` (keep `patient_name` / `patient_phone` snapshot or backfill into `patients` during migration before deprecating duplicate columns).
- **Backend API Impact:**
  - Add `GET /api/patients/search`, `POST /api/patients`, `GET /api/patients/:id`, `PATCH /api/patients/:id` (`receptionist`, `admin`, read-only for `doctor`).
- **Frontend Impact:**
  - Add patient lookup/quick-register step in Receptionist Token Issuance and Online Self-Booking forms.
- **Security and Migration Risks:**
  - **PII Risk:** `patients` holds sensitive healthcare identity data; must enforce JWT + RBAC on all lookup endpoints and exclude `patient_phone`/MRN from public Socket.IO and public `/api/queues/public`.
  - **Family-phone collision:** Multiple patients (e.g., parent & child) frequently share one phone number; do not enforce `UNIQUE(phone)` alone—index `(phone)` and match `(phone, full_name)` or require explicit patient selection.

---

### GAP-03: Missing Doctor Profiles, Department Routing Modes, Schedules & Availability
- **Priority:** Critical
- **Current Implementation:**
  - `staff_users` (`001_initial_schema.sql:12-28`) has only `role ENUM('admin','receptionist','doctor')`, nullable `department_id`, and `is_active`.
  - `auth.service.js` and `department.service.js` provide no doctor metadata, schedules, or availability endpoints.
- **Missing Behavior:**
  - No `doctor_profiles` (consultation room, specialization, `availability_status`, `max_daily_tokens`, `avg_consult_minutes`), no `doctor_schedules` (shift days/hours/slot duration), no leave/override records, and no `departments.assignment_mode` (`'single_doctor' | 'multi_doctor'`) or public doctor directory API.
- **Recommended Solution:**
  - Add `doctor_profiles` (1:1 with `staff_users` where `role = 'doctor'`) and `doctor_schedules` / `doctor_availability_logs`.
  - Add `departments.assignment_mode` (or derive dynamically while enforcing single-doctor vs multi-doctor rules) and expose `GET /api/departments/:id/doctors` (public safe fields: `doctorId`, `fullName`, `specialization`, `roomNumber`, `availabilityStatus`, `isAcceptingWalkIns`).
  - Add doctor self-service & receptionist/admin availability toggle (`PATCH /api/doctors/:id/availability`).
- **Database Impact:**
  - New `doctor_profiles` and `doctor_schedules` tables; optional `assignment_mode` / `allow_online_booking` columns on `departments`.
- **Backend API Impact:**
  - Add `/api/doctors` endpoints (public department doctor listing without email/phone PII; protected schedule & availability management).
- **Frontend Impact:**
  - Doctor selector dropdown in online & receptionist booking; Doctor availability status switch (`Available`, `Busy`, `On Break`, `Unavailable`) in Doctor Console; Admin doctor profile/schedule form.
- **Security and Migration Risks:**
  - Never expose doctor personal email or internal staff metadata on public doctor selection endpoints.

---

### GAP-04: Missing Hybrid Doctor Assignment & Unsafe Multi-Doctor `call-next`
- **Priority:** Critical
- **Current Implementation:**
  - `POST /api/tokens` (`token.service.js:173-260`) creates tokens with `assigned_doctor_id = NULL`.
  - `callNextToken` (`token.service.js:262-303`) queries `WHERE department_id = ? AND queue_date = ? AND status = 'waiting'` with **no filter on `assigned_doctor_id`**.
  - `StaffDashboardPage.jsx` has no doctor selection or manual assignment/reassignment controls.
- **Missing Behavior:**
  1. **Preferred Doctor:** Patient/receptionist cannot select a `preferred_doctor_id` during token generation.
  2. **Auto-Assignment:** System does not automatically select an available doctor when no preference is given.
  3. **Manual Override:** Receptionist cannot manually assign or override `assigned_doctor_id`.
  4. **Multi-Doctor Isolation Bug:** In a multi-doctor department, Doctor A clicking `Call Next` can pull a waiting token that was specifically booked for Doctor B!
- **Recommended Solution:**
  - Add `preferred_doctor_id`, `assignment_source` (`'preferred' | 'auto' | 'manual'`), and `reassignment_required` (`TINYINT(1)`) on `tokens`.
  - Inside `issueToken` transaction:
    - If `preferredDoctorId` is provided: validate active doctor in that department & available/scheduled -> set `assigned_doctor_id = preferredDoctorId`, `assignment_source = 'preferred'`.
    - If omitted: run deterministic least-loaded available-doctor selection (`doctor_profiles.availability_status = 'available'` + fewest active `waiting`/`called`/`in_consultation` tokens today, `FOR UPDATE` / deterministic tie-break on `id`) -> set `assigned_doctor_id`, `assignment_source = 'auto'`. If no doctor is currently available, allow waiting unassigned (`reassignment_required = 1` or queued pending receptionist assignment per department policy).
  - Scope `callNextToken`:
    - When invoked by a `doctor` in a multi-doctor department, select `WHERE assigned_doctor_id = ?` (or `assigned_doctor_id IS NULL` only if department permits pooled queue), never stealing another doctor's explicitly assigned patient!
    - When invoked by `receptionist`/`admin`, accept optional `doctorId` to call next for a specific doctor's queue.
- **Database Impact:**
  - Alter `tokens` to add `preferred_doctor_id`, `assignment_source`, `reassignment_required`, and index `(assigned_doctor_id, queue_date, status, priority, sequence_number)`.
- **Backend API Impact:**
  - Extend `POST /api/tokens` (`preferredDoctorId?`, `assignedDoctorId?` for staff), `POST /api/tokens/call-next` (`doctorId?`), and add `PATCH /api/tokens/:id/assign` (`receptionist`, `admin`).
- **Frontend Impact:**
  - Add Preferred Doctor selector on booking/issuance forms, Doctor Queue filter ("My Patients") for doctors, and Assign/Reassign Doctor dropdown per token for receptionists.
- **Security and Migration Risks:**
  - Concurrency risk during auto-assignment under simultaneous requests; compute active load inside `withTransaction` and lock candidate doctor profile row(s) or `tokens` consistently to avoid deadlocks.

---

### GAP-05: Missing Doctor Unavailability Handling & Explicit Receptionist Reassignment Guardrail
- **Priority:** Critical
- **Current Implementation:**
  - `staff_users.is_active` (`001_initial_schema.sql:19`) is binary and only checked at login (`auth.service.js:79-81`). No mechanism handles a doctor becoming unavailable mid-shift while holding `waiting` or `called` tokens.
- **Missing Behavior:**
  - When a doctor goes unavailable (`off_duty` / `unavailable` / deactivated), their pending tokens remain silently stranded OR could be mishandled. Requirement states: *"If a doctor is unavailable, receptionist must handle reassignment. Never silently move the patient to another doctor."*
- **Recommended Solution:**
  - On `PATCH /api/doctors/:id/availability` (when transitioning to `'unavailable'` or `'off_duty'`) or staff deactivation:
    - Inside `withTransaction`, find all today's `waiting` / `called` tokens with `assigned_doctor_id = doctorId`.
    - **Do NOT change `assigned_doctor_id` to another doctor.** Instead, set `reassignment_required = 1`, `reassignment_reason = 'doctor_unavailable'`, write `DOCTOR_UNAVAILABLE_FLAGGED_TOKENS` to `audit_logs`, and emit an authenticated Socket.IO alert (`staff:reassignment_required`) to the reception room!
  - Require receptionist/admin to explicitly call `PATCH /api/tokens/:id/reassign` (selecting `newDoctorId` + `reason`), which clears `reassignment_required = 0`, updates `assigned_doctor_id`, logs `TOKEN_REASSIGNED` (with `previousDoctorId`, `newDoctorId`, `reason`) in `audit_logs`, and emits Socket.IO updates.
- **Database Impact:**
  - Add `reassignment_required`, `reassignment_reason` on `tokens`; add `token_reassignments` audit/history table (or dedicated columns + `audit_logs`).
- **Backend API Impact:**
  - `PATCH /api/doctors/:id/availability`, `GET /api/tokens?reassignmentRequired=true`, `PATCH /api/tokens/:id/reassign` (`receptionist`, `admin` only—doctors cannot silently push patients to peers without receptionist workflow unless explicitly authorized).
- **Frontend Impact:**
  - Prominent alert banner & filtered "Needs Reassignment" queue view in Receptionist Console with one-click doctor picker + reason.
- **Security and Migration Risks:**
  - Enforce `authorize('admin', 'receptionist')` on reassignment and never auto-fallback `assigned_doctor_id` inside `callNextToken` or `availability` transitions.

---

### GAP-06: Missing Online Self-Service Token Generation (Walk-In & Online)
- **Priority:** High
- **Current Implementation:**
  - `POST /api/tokens` (`server/src/routes/token.routes.js:45-51`) requires `authenticate` and `authorize('admin', 'receptionist')`.
  - `PublicQueuePage.jsx` only supports viewing the queue and tracking an existing token.
- **Missing Behavior:**
  - Patients cannot request/generate a token online without receptionist intervention, and there is no `source` (`'walk_in' | 'online' | 'appointment'`) tracking, rate-limiting/duplicate-token protection per phone+department+day, or online queue-cap enforcement.
- **Recommended Solution:**
  - Add `POST /api/public/tokens` (or `POST /api/tokens/online`) protected by strict rate limiting + duplicate-active-token guard (reject if same `phone` + `departmentId` + `queueDate` already has an active `waiting`/`called` token) + optional OTP/CAPTCHA/verification token.
  - Record `source = 'online'` and `created_by = NULL`, emit sanitized `queue:token_issued`, and return ONLY sanitized token + `aheadCount` (plus receipt code).
- **Database Impact:**
  - Add `source ENUM('walk_in','online','appointment')` on `tokens` and partial/composite uniqueness or lookup index `(department_id, queue_date, patient_id, status)`.
- **Backend API Impact:**
  - New `POST /api/public/tokens` endpoint with Zod schema + rate limiter + anti-abuse duplicate check.
- **Frontend Impact:**
  - New "Get Online Token" page/modal on `PublicQueuePage` with department selector, optional preferred doctor, patient name/phone, and digital token card.
- **Security and Migration Risks:**
  - **Abuse/Spam Risk:** Public token creation can be abused to flood hospital queues; mitigate with IP + phone-number rate limiting, max active tokens per phone per day, and department online quota toggles (`departments.allow_online_booking`).

---

### GAP-07: Missing Appointment Booking & Check-In Workflows
- **Priority:** High
- **Current Implementation:**
  - No `appointments` table, API endpoints, or UI exist anywhere in `server/` or `client/`.
- **Missing Behavior:**
  - Patients/receptionists cannot book future dated time-slot appointments with a department/doctor, confirm/reschedule/cancel appointments, or check in on arrival to convert an appointment into an active queue token.
- **Recommended Solution:**
  - Add `appointments` table (`id`, `branch_id`, `patient_id`, `department_id`, `doctor_id` nullable for any-available, `appointment_date`, `slot_start`, `slot_end`, `status`: `'booked' | 'checked_in' | 'cancelled' | 'no_show' | 'completed'`, `source`: `'online' | 'reception'`, `token_id`).
  - Implement check-in transaction (`POST /api/appointments/:id/check-in`): locks appointment `FOR UPDATE`, verifies `appointment_date` is today and status is `'booked'`, assigns doctor (if `doctor_id` null, runs hybrid auto-assign), issues token in `tokens` with `source = 'appointment'` and `appointment_id`, sets `appointments.status = 'checked_in'` & `token_id`, writes audit log, and emits Socket.IO update.
- **Database Impact:**
  - New `appointments` table; add `appointment_id` FK on `tokens`.
- **Backend API Impact:**
  - `GET /api/appointments/slots` (available slots by department/doctor/date), `POST /api/appointments` (online/reception), `GET /api/appointments`, `PATCH /api/appointments/:id/status`, `POST /api/appointments/:id/check-in`.
- **Frontend Impact:**
  - Patient Appointment Booking view; Receptionist "Today's Appointments & Check-In" tab.
- **Security and Migration Risks:**
  - Prevent double-booking the same doctor slot via unique/capacity lock inside `withTransaction` (`SELECT ... FOR UPDATE` on doctor schedule/slot bookings).

---

### GAP-08: Incomplete Consultation & Visit Lifecycle (`visits`)
- **Priority:** High
- **Current Implementation:**
  - `tokens` (`001_initial_schema.sql:50-55`) has `called_at`, `started_at`, `completed_at`, and `notes VARCHAR(500)`.
  - `StaffDashboardPage.jsx:398-415` only provides `Start` and `Complete` buttons without capturing clinical visit details or viewing patient visit history.
- **Missing Behavior:**
  - No `visits` (encounter) record linked to `patient_id`, `doctor_id`, `token_id`, and `appointment_id`.
  - No distinction between `skipped` (temporarily missed call, eligible for re-queue) and `no_show` (closed after threshold), nor structured visit fields (`chief_complaint`, `vitals`, `clinical_notes`, `diagnosis`, `follow_up_date`).
- **Recommended Solution:**
  - Add `visits` table created automatically when a token transitions to `in_consultation` (inside the same transaction!).
  - Allow doctors to update `visits` (`PATCH /api/visits/:id`) during/after consultation, view recent visits for the patient (`GET /api/patients/:id/visits`), and complete both the visit and token atomically.
  - Add `'no_show'` to token status enum (distinct from `'skipped'`) with `skip_count` tracking so receptionists can distinguish temporary skips from finalized no-shows.
- **Database Impact:**
  - New `visits` table (`token_id` UNIQUE FK, `patient_id` FK, `doctor_id` FK, `appointment_id` nullable FK); extend `tokens.status` enum with `'no_show'` and add `skip_count`.
- **Backend API Impact:**
  - `GET /api/visits/:id`, `PATCH /api/visits/:id` (`doctor`, `admin`), `GET /api/patients/:id/visits` (`doctor`, `admin`).
- **Frontend Impact:**
  - Doctor Consultation Drawer/Panel showing patient details, prior visit history, chief complaint/vitals/diagnosis/follow-up fields, and "Complete Visit".
- **Security and Migration Risks:**
  - Clinical notes & diagnoses are sensitive PHI: never emit `visits` data on Socket.IO, never log clinical fields in `audit_logs.metadata` or `logger.js`, and restrict `visits` write access to the assigned `doctor` (or `admin`).

---

### GAP-09: Socket.IO Staff Authorization, Room Cleanup Bug & Live Reassignment Alerts
- **Priority:** High
- **Current Implementation:**
  - `server/src/socket/index.js:16-38` accepts unauthenticated sockets, adds all to `'queue:all'`, and on `queue:unsubscribe` leaves `department:${id}` without rejoining `'queue:all'`.
  - `StaffDashboardPage.jsx:120-130` connects unauthenticated to the public socket and reloads `GET /api/tokens` on every public event.
- **Missing Behavior:**
  - No JWT-authenticated Socket.IO rooms (`staff:branch:<id>`, `staff:reception`, `doctor:<id>`) for private real-time alerts (such as `staff:reassignment_required` when a doctor becomes unavailable, or private `visit`/`check-in` alerts).
  - Unsubscribing from a department leaves the socket in zero rooms (`queue:all` was left on `queue:subscribe`).
- **Recommended Solution:**
  - Add optional JWT verification in `io.on('connection')` / `socket.use` or dedicated `/staff` Socket.IO namespace (`io.of('/staff')`) that verifies JWT before joining `staff:reception` or `doctor:<id>` rooms.
  - Fix `queue:unsubscribe` on public namespace to rejoin `'queue:all'` when the socket has no remaining `department:*` rooms.
- **Database Impact:**
  - None.
- **Backend API Impact:**
  - Update `server/src/socket/index.js` to add authenticated `/staff` namespace while preserving strict `sanitizePublicQueuePayload` on the public `/` namespace.
- **Frontend Impact:**
  - `StaffDashboardPage` connects to `/staff` namespace with JWT to receive instant `staff:reassignment_required` alerts and doctor-scoped updates.
- **Security and Migration Risks:**
  - Keep public `/` and authenticated `/staff` namespaces strictly separated so private staff/reassignment payloads can never accidentally broadcast to public waiting-room screens.

---

### GAP-10: Mid-Session Staff Deactivation & Auth Hardening
- **Priority:** Medium
- **Current Implementation:**
  - `authenticate` (`server/src/middleware/auth.js:5-30`) verifies JWT signature and expiry only; it does not check whether `staff_users.is_active` is still `1` or whether a token was revoked.
  - `server/src/middleware/rateLimit.js` is in-memory per process, and `app.js` does not configure `trust proxy`.
- **Missing Behavior:**
  - A deactivated doctor or receptionist retains access for up to 8 hours (`JWT_EXPIRES_IN=8h`) on existing API requests until token expiry.
  - Staff cannot change their own password, and admins cannot reset a staff member's password or reassign a staff member's `department_id`.
- **Recommended Solution:**
  - Add `token_version` (`INT UNSIGNED DEFAULT 1`) on `staff_users`, include `tv` in JWT payload, and check `is_active` + `token_version` (via short-TTL cache or lightweight indexed PK lookup) in `authenticate`. Increment `token_version` on deactivation or password reset.
  - Add `PATCH /api/staff/:id` (admin update role/department/reset password) and `POST /api/auth/change-password`.
- **Database Impact:**
  - Add `token_version` to `staff_users`.
- **Backend API Impact:**
  - Update `authenticate`, `auth.service.js`, and add `PATCH /api/staff/:id` & `POST /api/auth/change-password`.
- **Frontend Impact:**
  - Admin staff edit/reset-password modal; staff password change option.
- **Security and Migration Risks:**
  - Low migration risk (default `token_version = 1` for existing staff). Ensure `app.set('trust proxy', 1)` is configurable via env before deploying behind Nginx/ALB so rate limiting keys off the real client IP.

---

### GAP-11: Automated Integration, Concurrency & E2E Browser Test Coverage
- **Priority:** High
- **Current Implementation:**
  - `server/tests/*.test.js`: 24/24 tests pass, **all using injected in-memory DB/transaction stubs** (`createAuthService({ query, withTransaction })`, `createTokenService({ ... })`).
  - `client/tests/*.test.jsx`: 3/3 Vitest + RTL tests pass, **using mocked `fetch` and mocked `socket.js`**.
  - `chrome_devtools` browser automation failed (`ENOENT` on `DevToolsActivePort`).
- **Missing Behavior:**
  - No automated test runs against a real MySQL instance to verify `001_initial_schema.sql` constraints, InnoDB `FOR UPDATE` locking under concurrent `Promise.all` token issuance, or transaction rollback on failure.
  - No automated live Socket.IO test in `npm test`.
  - No headless Playwright/Chromium E2E suite independent of the user's Chrome remote debugging flag.
- **Recommended Solution:**
  - Add `server/tests/integration/*.db.test.js` (gated by `TEST_DB_NAME` / `RUN_DB_TESTS=1`) verifying real MySQL transactions, concurrency, hybrid assignment, and doctor unavailability guardrails.
  - Add Playwright (`@playwright/test`) headless Chromium E2E tests covering desktop + mobile viewports across public board, patient booking, receptionist, doctor, and admin workflows.
- **Database Impact:**
  - Dedicated `mediqueue_test` database schema for CI/local integration runs.
- **Backend / Frontend Impact:**
  - Add `test:integration` and `test:e2e` npm scripts; no runtime code impact.
- **Security and Migration Risks:**
  - Never run destructive integration tests against the development/production `DB_NAME`; enforce an explicit separate `TEST_DB_NAME` guard.
