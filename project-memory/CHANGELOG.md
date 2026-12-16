# Changelog

## 2026-12-08
- Linked local workspace to `https://github.com/vishaljatav777/Mediqueue.git` (`main` tracking `origin/main`, pulled `LICENSE` and `README.md`).
- Added `.gitignore` and root `package.json` scripts.
- Scaffolded `server/` (Express app, Zod env/request validation, MySQL pool + `withTransaction`, `001_initial_schema.sql` + migration runner, JWT/RBAC middleware, PII-redacting logger, allowlist Socket.IO sanitizer, `GET /api/health`, and 8 unit tests).
- Scaffolded `client/` (React 19 + Vite 6 + Tailwind CSS v4 shell, `AuthContext`, `api.js`, `socket.js`, `PublicQueuePage`, `StaffLoginPage`, `StaffDashboardPage`).
- Verified `npm --prefix server test` (8/8 passing) and `npm --prefix client run build` (passing).
- Executed `001_initial_schema.sql` against local MySQL and seeded default departments via `server/src/db/seed.js`.
- Implemented `audit.service.js`, `auth.service.js`, `department.service.js`, Zod validators, controllers, and `/api/auth`, `/api/staff`, and `/api/departments` routes with JWT + backend RBAC.
- Wired `StaffLoginPage.jsx` and `StaffDashboardPage.jsx` to live auth, department, and staff APIs (`client/src/services/api.js`).
- Verified `npm --prefix server test` (14/14 passing) and `npm --prefix client run build` (passing).
- Implemented transactional token & queue backend (`token.validator.js`, `token.service.js`, `token.controller.js`, `token.routes.js`): `queue_counters` row locking, strict status transition machine, doctor department RBAC, `audit_logs` writes, and allowlist-sanitized Socket.IO broadcasts (`queue:token_issued`, `queue:token_updated`).
- Wired `PublicQueuePage.jsx` (live board, department filter, token tracker) and `StaffDashboardPage.jsx` (token issuance, call-next, consultation status workflow).
- Added `token.service.test.js` and `token.routes.test.js`; verified 22/22 backend tests and `vite build`.
- Executed `npm run seed` against MySQL and seeded initial admin user (`userId: 1`).
- Added sliding-window rate limiting (`rateLimit.js`) on `POST /api/auth/login` and `GET /api/tokens/track`.
- Implemented Admin Audit History API (`GET /api/audit-logs`) and Audit History viewer in `StaffDashboardPage.jsx`.
- Added `audit.ratelimit.test.js`; verified 24/24 backend tests, `vite build`, and live MySQL + Express smoke check (`database: "connected"`, 4 seeded departments).

## 2026-12-11
- Verified 24/24 backend tests and executed a live MySQL + Express + Socket.IO E2E check (concurrent `queue_counters` token numbering, emergency priority ordering, state transitions, PII-free Socket.IO broadcasts, and `audit_logs` verification).
- Confirmed running MediQueue backend (`http://localhost:5000`, `database: "connected"`, `CARD,GEN,ORTH,PED`) and Vite frontend (`http://localhost:5173`, `200 OK`).
- Audited and fixed frontend queue/staff gaps: added `Re-queue` and `Call` actions for `skipped` tokens, `Skip / No-Show` label, status filter, `Call Next` department guard, loading/error/busy states, persistent Socket.IO subscription on `PublicQueuePage.jsx`, automatic admin audit refresh, and mobile responsive refinements (`App.jsx`, `PublicQueuePage.jsx`, `StaffDashboardPage.jsx`).
- Added Vitest + React Testing Library integration tests (`client/tests/PublicQueuePage.test.jsx`, `client/tests/StaffWorkflow.test.jsx`); verified 3/3 frontend tests, `vite build`, and 24/24 backend tests.
- Completed MediQueue Phase 1 Stabilization — Workstream 1 (Branch Foundation & Hospital-Local Queue Dates): authored partial-safe `002_stabilization.sql`, `utils/timezone.js` (IANA validation & local `queue_date`), `HOSPITAL_TIMEZONE` / `DEFAULT_BRANCH_CODE` env validation, `branch.service.js`, branch-scoped queries/services, `FOR UPDATE OF d` lock ordering + deadlock retry in `db.js`, `branch.timezone.test.js`, and isolated MySQL `workstream1.db.test.js` (29/29 unit tests, 3/3 DB integration tests, 3/3 client tests passing).
- Executed `002_stabilization.sql` on local `mediqueue` MySQL database after `mysqldump` backup (`C:\Project\Mediqueue\backups\mediqueue_pre_002_2026-12-11.sql`, 13415 bytes); configured Branch `1` (`MAIN`) and `server/.env` to `HOSPITAL_TIMEZONE=Asia/Kolkata`; verified live backend endpoints and full regression suites (29/29 server unit, 3/3 DB integration, 3/3 client).
- Implemented Workstream 2 (JWT Token Revocation & Staff Session Security): authored `003_workstream2_auth.sql` (`staff_users.token_version`), DB-backed `createAuthenticate` verifying `tv`, `is_active`, and `branch_is_active` on every request without caching, transactional `logout` (revoking all sessions + `STAFF_LOGOUT` audit), `logout-all`, `change-password`, admin `reset-password` & `revoke-tokens`, `token_version` increment on deactivation, `.gitignore` backup exclusions, and `workstream2.db.test.js` (32/32 server unit, 6/6 DB integration, 3/3 client tests, `vite build` passing).
- Completed pre-Workstream 3 release engineering preparation: confirmed live DB `mediqueue` is at migration `003` with matching running backend on port `5000` (read-only verification passed; live mutating auth endpoints not yet manually tested), created and restore-verified full backup `C:\Project\Mediqueue\backups\mediqueue_post_003_2026-12-11_16-14-18.sql` (`16338` bytes), audited Git safety (`.env` and `backups/` excluded; no uncommitted secrets/PII), and reconciled all 9 `project-memory/` docs before Workstream 3.

## 2026-12-16
- Amended & pushed Workstream 1–2 stabilization commit `8dfced3` (`main` -> `origin/main`).
- Implemented Workstream 3 — Milestone 3A (Doctor Foundation, pre-migration): authored idempotent `004_workstream3_doctors.sql`, `doctor.service.js`/`validator.js`/`controller.js`/`routes.js`, `department.service.js` `assignment_mode`, `auth.service.js` linked `doctor_profiles` lifecycle & soft deactivation, `token.service.js` `doctor_profiles.id` hygiene fix, `doctor.service.test.js`, and isolated MySQL `workstream3_m3a.db.test.js`.
- Completed Milestone 3A targeted engineering audit hardening: upgraded `004_workstream3_doctors.sql` with `_migration_004_doctor_remap` checkpoint + atomic `START TRANSACTION` conversion & pre-drop unmapped reference validation, enforced unified `isDoctorEligibleForAssignment` policy excluding `'busy'`/`'on_break'`/`'off_duty'`/`'unavailable'`, and verified mid-migration interruption recovery + colliding IDs + post-004 runtime compatibility (`40/40` unit/route tests, `9/9` real-MySQL tests, `3/3` client tests passing; awaiting review before applying `004` to live `mediqueue`).
