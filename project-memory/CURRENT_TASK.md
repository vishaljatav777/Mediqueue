# Current Task

## Current Development Objective
Implement Staff Authentication & RBAC, Department APIs, Database Migration/Seed Execution, and Frontend Staff Login/Console integration.

## Files Currently Being Modified
- `server/src/services/*`, `server/src/controllers/*`, `server/src/routes/*`, `server/src/validators/*`, `server/src/db/seed.js`, `server/src/app.js`, `server/tests/*`
- `client/src/services/api.js`, `client/src/pages/StaffLoginPage.jsx`, `client/src/pages/StaffDashboardPage.jsx`
- `project-memory/*.md`

## Current Implementation State
- MySQL migration (`001_initial_schema.sql`) applied and default departments seeded.
- Auth, RBAC, Staff, Department, and Audit backend modules implemented and verified with 14/14 passing tests.
- Frontend login and staff console wired and verified via `vite build`.

## Immediate Blockers
- None. (To seed an initial admin locally, add `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` to `server/.env` and run `npm run seed`.)

## Next Action
Implement the Transactional Token & Queue Service (`POST /api/tokens` with `queue_counters` locking, `GET /api/queues/public`, `PATCH /api/tokens/:id/status`, `audit_logs`, and sanitized `emitPublicQueueUpdate` broadcasts) plus automated tests.
