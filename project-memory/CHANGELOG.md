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
