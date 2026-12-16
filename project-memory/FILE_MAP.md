# File Map

## Important Folders
- `project-memory/` — Persistent engineering memory and architecture/stabilization docs (`IMPLEMENTATION_ROADMAP.md`, `REAL_WORLD_GAP_ANALYSIS.md`, `PROPOSED_DATA_ARCHITECTURE.md`, `STABILIZATION_DESIGN.md`, `STABILIZATION_TEST_PLAN.md`, `PRE_MIGRATION_REVIEW.md`, plus operational docs).
- `server/` — Node.js + Express + Socket.IO + MySQL backend.
- `server/migrations/` — Numbered SQL schema migrations (`001`–`004`).
- `server/tests/` — Automated unit/route tests (`node --test`) and `server/tests/integration/` isolated real-MySQL DB suites.
- `client/` — React + Vite + Tailwind CSS frontend.
- `backups/` — Gitignored local `mysqldump` SQL checkpoints.

## Important Source Files

### Root
- `package.json` — Convenience npm scripts (`dev:server`, `dev:client`, `test:server`, `build:client`, `migrate`, `seed`).
- `.gitignore` — Excludes `node_modules/`, `.env*`, `backups/`, `*_backup.sql`, build outputs, and logs.

### Backend (`server/`)
- `server/src/server.js` — Process entrypoint; validates env, initializes DB pool + Socket.IO, handles shutdown.
- `server/src/app.js` — Express app factory (`createApp`) mounting `/api/health`, `/api/auth`, `/api/staff`, `/api/departments`, `/api/doctors`, `/api/queues`, `/api/tokens`, `/api/audit-logs`.
- `server/src/config/env.js` — Zod schema validation for environment variables, `DEFAULT_BRANCH_CODE`, valid IANA `HOSPITAL_TIMEZONE`, and JWT config.
- `server/src/config/db.js` — `mysql2/promise` pool, parameterized `query()`, and `withTransaction()` with bounded `ER_LOCK_DEADLOCK` retries.
- `server/src/db/migrate.js` — MySQL migration runner tracking `schema_migrations`.
- `server/src/db/seed.js` — Idempotent seed runner for branch-scoped default departments and optional env-configured admin user.
- `server/migrations/001_initial_schema.sql` — Initial tables (`departments`, `staff_users`, `queue_counters`, `tokens`, `audit_logs`).
- `server/migrations/002_stabilization.sql` — Workstream 1: `branches` table (`MAIN` ID `1`), `branch_id` backfill/FKs/unique constraints across `departments`, `staff_users`, `queue_counters`, `tokens`, and `audit_logs`.
- `server/migrations/003_workstream2_auth.sql` — Workstream 2: adds `staff_users.token_version INT UNSIGNED NOT NULL DEFAULT 1`.
- `server/migrations/004_workstream3_doctors.sql` — Workstream 3 (Milestone 3A): adds `departments.assignment_mode`, `doctor_profiles`, `tokens.reassignment_required`/`reassignment_reason`, single-run legacy `assigned_doctor_id` remap, and composite `doctor_profiles` FKs.
- `server/src/middleware/auth.js` — DB-backed `authenticate` (`createAuthenticate` / `createDbAuthStateLookup` checking `token_version`, `is_active`, and `branch_is_active` with zero caching) and `authorize(...roles)`.
- `server/src/middleware/validate.js` — Zod validation middleware for `body`, `params`, `query`.
- `server/src/middleware/rateLimit.js` — Sliding-window in-memory rate limiter (`429 RATE_LIMITED`).
- `server/src/middleware/errorHandler.js` — `notFoundHandler` and centralized `errorHandler`.
- `server/src/validators/auth.validator.js` — Zod schemas for login, staff management, `change-password`, admin password reset, and token revocation.
- `server/src/validators/department.validator.js` — Zod schemas for branch-aware department queries, `assignmentMode`, creation, updates, and `/:id/doctors`.
- `server/src/validators/doctor.validator.js` — Zod schemas for doctor queries, profile edits, and availability updates.
- `server/src/validators/token.validator.js` — Zod schemas for branch-aware token issuance, queue filters, tracking, call-next, and status updates.
- `server/src/validators/audit.validator.js` — Zod schemas for paginated audit log queries.
- `server/src/services/branch.service.js` — Branch context lookup and active-branch validation (`resolveBranchContext`).
- `server/src/services/audit.service.js` — Branch-scoped, PII-redacting `recordAuditLog` and `listAuditLogs` helpers.
- `server/src/services/auth.service.js` — Staff login (`tv` JWT claim), DB-checked profile lookup, transactional `logout`/`logout-all`/`change-password`/admin `reset-password`/`revoke-tokens`, and status updates (`token_version` increment).
- `server/src/services/doctor.service.js` — Canonical `resolveDoctorAccount` (`doctor_profiles.id`), doctor directory, profile updates, and non-silent unavailability token flagging (`flagAssignedTokensReassignmentInTx`).
- `server/src/services/department.service.js` — Branch-scoped public/admin department queries, `assignment_mode` guardrails, and transactional mutations.
- `server/src/services/token.service.js` — Branch-scoped transactional token numbering (locking `departments` `FOR UPDATE OF d` before `queue_counters`), hospital-local `queue_date`, state-machine transitions, doctor department RBAC, PII-safe public queries, and Socket.IO broadcasts.
- `server/src/controllers/auth.controller.js`, `department.controller.js`, `doctor.controller.js`, `token.controller.js`, `audit.controller.js` — HTTP handlers for `/api/*`.
- `server/src/routes/health.routes.js`, `auth.routes.js`, `department.routes.js`, `doctor.routes.js`, `token.routes.js`, `audit.routes.js` — Route definitions.
- `server/src/socket/sanitizer.js` & `index.js` — Allowlist-sanitized Socket.IO server (currently `queue:all`, `department:<id>`; branch/unsubscribe fix deferred).
- `server/src/utils/timezone.js` — Validated IANA timezone helper and branch-local `YYYY-MM-DD` `queue_date` computation.
- `server/src/utils/errors.js` & `logger.js` — `AppError` subclasses and PII-redacting JSON logger.
- `server/tests/` — Unit/route tests (`auth`, `auth.service`, `routes.rbac`, `audit.ratelimit`, `branch.timezone`, `doctor.service`, `health`, `sanitizer`, `token.routes`, `token.service`) and real-MySQL DB suites (`integration/workstream1.db.test.js`, `integration/workstream2.db.test.js`, `integration/workstream3_m3a.db.test.js`).

### Frontend (`client/`)
- `client/vite.config.js` — Vite + React + Tailwind v4 + Vitest (`jsdom`) configuration.
- `client/tests/setup.js`, `PublicQueuePage.test.jsx`, `StaffWorkflow.test.jsx` — React Testing Library frontend integration tests.
- `client/src/App.jsx` — Responsive top navigation shell and routes (`/`, `/login`, `/staff`).
- `client/src/context/AuthContext.jsx` — Session storage auth wrapper.
- `client/src/services/api.js` — REST helpers for health, auth, staff, departments, public queues/tracking, and token workflows.
- `client/src/services/socket.js` — Socket.IO client singleton.
- `client/src/pages/PublicQueuePage.jsx` — Real-time public queue display ("Now Serving" / "Waiting") + token tracker with loading/error states and persistent Socket.IO listener.
- `client/src/pages/StaffLoginPage.jsx` — Staff sign-in form wired to `POST /api/auth/login`.
- `client/src/pages/StaffDashboardPage.jsx` — Role-verified staff console with status filtering, Call Next, Skip/No-Show, Re-queue, loading/busy guards, and admin management + audit history.

## Dependencies Between Major Modules
- `server/src/app.js` -> `routes/*`, `services/*`, `middleware/errorHandler.js`
- `auth.middleware` -> `config/db.js` (`staff_users` + `branches` lookup)
- `auth.service.js` / `department.service.js` / `token.service.js` -> `config/db.js`, `services/audit.service.js`, `services/branch.service.js`, `utils/timezone.js`, `utils/errors.js`
- `token.service.js` -> `socket/index.js`, `socket/sanitizer.js`
- `client/src/pages/PublicQueuePage.jsx` -> `services/api.js`, `services/socket.js`
- `client/src/pages/StaffLoginPage.jsx` -> `services/api.js`, `context/AuthContext.jsx`
- `client/src/pages/StaffDashboardPage.jsx` -> `services/api.js`, `services/socket.js`, `context/AuthContext.jsx`
