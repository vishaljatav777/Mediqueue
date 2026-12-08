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
