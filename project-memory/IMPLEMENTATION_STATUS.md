# Implementation Status

## Workspace State
- Git linked to `origin` (`https://github.com/vishaljatav777/Mediqueue.git`), branch `main` (`HEAD` `8dfced3`, followed by local uncommitted Workstream 3 Milestone 3A + Milestone 3B changes).
- Local MySQL (`mediqueue` at `127.0.0.1:3306`) remains at migration `004` (`001`–`004` recorded in `schema_migrations`; pre-004 backup at `C:\Project\Mediqueue\backups\mediqueue_pre_004_2026-12-18_11-06-55.sql`). Migration `005_workstream3_assignment.sql` is authored and isolated-DB verified, **not yet executed on live `mediqueue`**.

## Completed Features
- **Workstream 1 (Branch Foundation & Hospital-Local Queue Dates — Completed & Applied):** `002_stabilization.sql`, `branches` (`MAIN`, `Asia/Kolkata`), IANA timezone validation (`server/src/utils/timezone.js`), branch context resolution (`branch.service.js`), branch-scoped queries, `FOR UPDATE OF d` lock ordering + bounded deadlock retry in `db.js`.
- **Workstream 2 (JWT Token Revocation & Staff Session Security — Completed & Migration 003 Applied):** `003_workstream2_auth.sql`, DB-backed `authenticate` checking `token_version`/`is_active`/`branch_is_active` without caching, transactional `logout` / `logout-all` / password management.
- **Workstream 3 — Milestone 3A (Doctor Foundation — Completed & Migration 004 Applied):**
  - Partial-safe, crash-recoverable migration `server/migrations/004_workstream3_doctors.sql` (`departments.assignment_mode`, `doctor_profiles` with `ON DELETE RESTRICT`, `tokens.reassignment_required` / `reassignment_reason`, `_migration_004_doctor_remap` checkpoint + atomic `START TRANSACTION` legacy `tokens.assigned_doctor_id` remap to `doctor_profiles.id` with composite FK).
  - `doctor.service.js` (`resolveDoctorAccount`, separated `isDoctorAvailableForAutoAssignment` & `isDoctorEligibleForWalkInAutoAssignment`, `listAvailableDoctorsForAssignment({ walkInOnly })`, `assertSingleDoctorAttendingConstraintInTx` counting both `'available'` and `'busy'` in `single_doctor` departments, `listDoctors`, `getDoctorById`, `updateDoctorProfile`, `updateDoctorAvailability`, non-silent unavailability flagging) + `/api/doctors` & `/api/departments/:id/doctors`.
  - `department.service.js` (`assignmentMode` support & `single_doctor` switch guard counting both `'available'` and `'busy'` attending doctors).
  - `auth.service.js` (`createStaffUser` doctor `departmentId` validation + profile creation + attending constraint check, `updateStaffActiveStatus` reactivation attending check + soft deactivation + flagging, `doctorProfileId` hydration).
  - `token.service.js` doctor ID hygiene fix (`doctor_profiles.id` join & resolution).

- **Workstream 3 — Milestone 3B (Hybrid Doctor Assignment, Token Assignment & Reassignment Ledger — Implemented, Pending Live Migration `005`):**
  - Idempotent migration `server/migrations/005_workstream3_assignment.sql` (`uq_staff_users_id_branch`, `uq_tokens_id_dept_branch`, `tokens.preferred_doctor_id`, `tokens.assignment_source`, and retention-safe `token_reassignments` with `ON DELETE RESTRICT` composite FKs).
  - Hybrid assignment in `token.service.js`: manual override (`assignedDoctorId`, preserving `preferred_doctor_id` separately), explicit `preferredDoctorId`, `busy` allowed explicitly & excluded from auto-assign, `is_accepting_walk_ins = 0` enforced for both preferred and manual override, deterministic least-loaded `auto` assignment (`COUNT(*) ASC, dp.id ASC` under `FOR UPDATE`), `multi_doctor` 409 when no eligible doctor exists, and `single_doctor` unassigned fallback.
  - Doctor queue isolation & RBAC: `call-next` requires `availability_status = 'available'` and canonical `doctor_profiles.id` scoping in `multi_doctor`; `PATCH /api/tokens/:id/status` removes `assignedDoctorId` bypass and restricts `called -> in_consultation` / `in_consultation -> completed` to `doctor`/`admin` (`receptionist` -> `403`); `PATCH /api/tokens/:id/reassign` & `GET /api/tokens/:id/reassignments` implement immutable reassignment ledger (`called -> waiting`) with `TOKEN_REASSIGNED` audit logging.
  - Socket.IO `/staff` authenticated namespace (`tv`, `isActive`, `branchIsActive` checked against MySQL; `staff:branch:<branchId>` alerts on post-commit `notifyReassignmentRequiredPostCommit`; `sanitizePublicToken` emits `reassignmentRequired` boolean only).

## Partially Completed Features
- Live mutating authentication revocation flows remain verified in isolated MySQL rather than manually exercised on port `5000`.
- Migration `005_workstream3_assignment.sql` completed full `mysqldump` backup (`C:\Project\Mediqueue\backups\mediqueue_pre_005_2026-12-18_11-36-00.sql`, `19602` bytes), isolated restore verification (`mediqueue_m3b_restore_verify_20261218`), and double-run migration rehearsal (`mediqueue_m3b_rehearsal_20261218`); live `mediqueue` remains untouched at migration `004` awaiting live execution approval.

## Pending Features
- **Workstream 3 — Milestone 3C:** Frontend UI updates for doctor profiles, availability controls, preferred/manual doctor selection, and receptionist reassignment workflow.
- Later stabilization & QA workstreams: public Socket.IO `queue:unsubscribe` / branch room scoping cleanup and Playwright browser E2E suite.

## Testing Status (2026-12-18 — Milestone 3B Pre-Live-Migration Verification)
- **Backend Unit & Route Tests (`npm --prefix server test`):** `49/49` passed.
- **Isolated Real-MySQL Integration Tests (`npm --prefix server run test:integration`):** `13/13` passed (`workstream1`, `workstream2`, `workstream3_m3a`, `workstream3_m3b`).
- **Frontend Integration Tests (`npm --prefix client test`):** `3/3` passed (`vitest run`).

## Known Limitations
- Legacy pre-003 JWTs without a `tv` claim are rejected (`401`), requiring staff re-login.
- Socket.IO still uses department/global rooms (`queue:all`, `department:<id>`) without branch room isolation until a later stabilization workstream.
