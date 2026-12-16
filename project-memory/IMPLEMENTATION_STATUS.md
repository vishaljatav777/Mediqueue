# Implementation Status

## Workspace State
- Git linked to `origin` (`https://github.com/vishaljatav777/Mediqueue.git`), branch `main` (`HEAD` `8dfced3`, followed by local uncommitted Milestone 3A changes).
- Local MySQL (`mediqueue` at `127.0.0.1:3306`) remains untouched at migration `003`; `004_workstream3_doctors.sql` is authored and verified in isolated MySQL (`mediqueue_ws3_m3a_test`) and awaits review/approval before live execution.

## Completed Features
- **Workstream 1 (Branch Foundation & Hospital-Local Queue Dates — Completed & Applied):** `002_stabilization.sql`, `branches` (`MAIN`, `Asia/Kolkata`), IANA timezone validation (`server/src/utils/timezone.js`), branch context resolution (`branch.service.js`), branch-scoped queries, `FOR UPDATE OF d` lock ordering + bounded deadlock retry in `db.js`.
- **Workstream 2 (JWT Token Revocation & Staff Session Security — Completed & Migration 003 Applied):** `003_workstream2_auth.sql`, DB-backed `authenticate` checking `token_version`/`is_active`/`branch_is_active` without caching, transactional `logout` / `logout-all` / password management.
- **Workstream 3 — Milestone 3A (Doctor Foundation — Code & Tests Ready, Migration `004` Pending Approval):**
  - Partial-safe, crash-recoverable migration `server/migrations/004_workstream3_doctors.sql` (`departments.assignment_mode`, `doctor_profiles` with `ON DELETE RESTRICT`, `tokens.reassignment_required` / `reassignment_reason`, `_migration_004_doctor_remap` checkpoint + atomic `START TRANSACTION` legacy `tokens.assigned_doctor_id` remap to `doctor_profiles.id` with composite FK).
  - `doctor.service.js` (`resolveDoctorAccount`, `isDoctorEligibleForAssignment` + `listAssignableDoctors` enforcing `available` only and excluding `busy`/`on_break`/`off_duty`/`unavailable`, `listDoctors`, `getDoctorById`, `updateDoctorProfile`, `updateDoctorAvailability`, non-silent unavailability flagging) + `/api/doctors` & `/api/departments/:id/doctors`.
  - `department.service.js` (`assignmentMode` support & single-doctor check aligned with `'available'` policy).
  - `auth.service.js` (`createStaffUser` doctor `departmentId` validation + profile creation, `updateStaffActiveStatus` soft deactivation + flagging, `doctorProfileId` hydration).
  - `token.service.js` doctor ID hygiene fix (`doctor_profiles.id` join & resolution).

## Partially Completed Features
- Workstream 3 Milestone 3A live DB migration (`004_workstream3_doctors.sql`) — awaiting review & approval before applying to live `mediqueue`.
- Live mutating authentication endpoints on port `5000` remain verified in isolated MySQL rather than manually tested on live `mediqueue`.

## Pending Features
- Apply `004_workstream3_doctors.sql` locally after backup.
- **Workstream 3 — Milestone 3B & 3C:** Hybrid assignment (preferred / auto least-loaded / manual override), isolated `multi_doctor` `call-next`, `PATCH /api/tokens/:id/reassign`, `token_reassignments` ledger, staff reassignment alerts, and frontend UI updates.
- Later stabilization & QA workstreams: Socket.IO `queue:unsubscribe` / branch room scoping fix and Playwright browser E2E suite.

## Testing Status (2026-12-16 — Milestone 3A Audit Hardening)
- **Backend Unit & Route Tests (`npm --prefix server test`):** `40/40` passed.
- **Isolated Real-MySQL Integration Tests (`npm --prefix server run test:integration`):** `9/9` passed (`workstream1.db.test.js` [3] + `workstream2.db.test.js` [3] + `workstream3_m3a.db.test.js` [3] covering double-run `004` idempotency, crash interruption & recovery before/after token conversion, colliding legacy IDs, duplicate/cross-dept FK rejection, explicit `busy != available` policy, and runtime auth/token compatibility).
- **Frontend Integration Tests (`npm --prefix client test`):** `3/3` passed (`vitest run`).

## Known Limitations
- Because Milestone 3A code queries `doctor_profiles`, `departments.assignment_mode`, and `tokens.reassignment_required`, live `/api/auth`, `/api/doctors`, `/api/departments`, and `/api/tokens` endpoints require applying `004_workstream3_doctors.sql` before running against `mediqueue`.
- Legacy pre-003 JWTs without a `tv` claim are rejected (`401`), requiring staff re-login.
- Socket.IO still uses department/global rooms (`queue:all`, `department:<id>`) without branch room isolation until a later stabilization workstream.
