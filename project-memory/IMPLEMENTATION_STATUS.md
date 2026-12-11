# Implementation Status

## Workspace State
- Git linked to `origin` (`https://github.com/vishaljatav777/Mediqueue.git`), branch `main` (WS1 & WS2 changes currently uncommitted pending release review).
- Local MySQL (`mediqueue` at `127.0.0.1:3306`) is at migration `003` (`001_initial_schema.sql`, `002_stabilization.sql`, and `003_workstream2_auth.sql` recorded in `schema_migrations`; Branch `1` `MAIN` configured to `Asia/Kolkata`; `staff_users.token_version = 1` for `id = 1`).
- Read-only runtime verification of WS1 & WS2 passed on port `5000`, and a fresh post-003 backup (`C:\Project\Mediqueue\backups\mediqueue_post_003_2026-12-11_16-14-18.sql`, `16338` bytes) was created and restore-validated in an isolated database.

## Completed Features
- **Workstream 1 (Branch Foundation & Hospital-Local Queue Dates — Completed & Applied):** `002_stabilization.sql` applied, `branches` (`MAIN`, `Asia/Kolkata`), IANA timezone validation (`server/src/utils/timezone.js`), branch context resolution (`branch.service.js`), branch-scoped queries, `FOR UPDATE OF d` lock ordering + bounded deadlock retry in `db.js`.
- **Workstream 2 (JWT Token Revocation & Staff Session Security — Completed & Migration 003 Applied):**
  - Partial-safe migration `server/migrations/003_workstream2_auth.sql` applied (`staff_users.token_version INT UNSIGNED NOT NULL DEFAULT 1`).
  - DB-backed `authenticate` (`createAuthenticate` / `createDbAuthStateLookup` in `middleware/auth.js`) checking `is_active`, `branch_is_active`, and `token_version` on every request with zero caching, rejecting legacy JWTs without `tv`.
  - Transactional session security & audit endpoints (`POST /api/auth/logout` & `POST /api/auth/logout-all` — both increment `token_version` transactionally to revoke all sessions for the staff account, `POST /api/auth/change-password`, `PATCH /api/staff/:id/password`, `POST /api/staff/:id/revoke-tokens`, and `token_version + 1` on `updateStaffActiveStatus`).
  - `.gitignore` excludes `.env*`, `backups/`, and `*_backup.sql`.

## Partially Completed Features
- None in WS1 or WS2; live mutating authentication endpoints on port `5000` have not yet been manually tested against live `mediqueue` (verified via isolated real-MySQL tests and read-only live HTTP checks).

## Pending Features
- **Workstream 3 (Next Development Workstream):** Doctor identity (`doctor_profiles`), `assignment_mode` (`single_doctor` / `multi_doctor`), authorized doctor assignment, and isolated multi-doctor `call-next` / status updates.
- Later stabilization & QA workstreams: Socket.IO `queue:unsubscribe` / branch room scoping fix and Playwright browser E2E suite.

## Testing Status (2026-12-11)
- **Read-Only Live Runtime & DB Check (Post-003):** Passed on `mediqueue` (`001`–`003` applied, `token_version` schema verified, `GET /api/health` -> `200`, `GET /api/auth/me` with legacy/revoked JWT -> `401`, valid `tv: 1` JWT -> `200`, unauthenticated session-management routes -> `401`).
- **Backup Restore Validation:** Fresh dump (`mediqueue_post_003_2026-12-11_16-14-18.sql`, `16338` bytes) restored and verified cleanly in isolated temporary `mediqueue_backup_verify` DB.
- **Prior Automated Suites (Pre-Release-Prep Docs Check):** Backend unit/route (`32/32` passed), isolated real-MySQL integration (`6/6` passed in `workstream1.db.test.js` & `workstream2.db.test.js`), frontend integration (`3/3` passed), `vite build` passed.
- **Not Yet Manually Tested Live:** State-mutating live auth endpoints (`POST /api/auth/login`, `logout`, `logout-all`, `change-password`, `PATCH /api/staff/:id/password`, `POST /api/staff/:id/revoke-tokens`, `PATCH /api/staff/:id/status`) have not yet been manually exercised against live `mediqueue`.

## Known Limitations
- Legacy pre-003 JWTs without a `tv` claim are rejected (`401`), requiring staff re-login.
- Socket.IO still uses department/global rooms (`queue:all`, `department:<id>`) without branch room isolation until a later stabilization workstream.
