# File Map

## Important Folders
- `project-memory/` — Persistent engineering memory documents.
- `server/` — Node.js + Express + Socket.IO + MySQL backend.
- `server/migrations/` — Numbered SQL schema migrations.
- `server/tests/` — Automated backend tests (`node --test`).
- `client/` — React + Vite + Tailwind CSS frontend.

## Important Source Files

### Root
- `package.json` — Convenience npm scripts (`dev:server`, `dev:client`, `test:server`, `build:client`, `migrate`, `seed`).
- `.gitignore` — Excludes `node_modules/`, `.env*`, build outputs, and logs.

### Backend (`server/`)
- `server/src/server.js` — Process entrypoint; validates env, initializes DB pool + Socket.IO, handles shutdown.
- `server/src/app.js` — Express app factory (`createApp`) mounting `/api/health`, `/api/auth`, `/api/staff`, `/api/departments`.
- `server/src/config/env.js` — Zod schema validation for environment variables and JWT config.
- `server/src/config/db.js` — `mysql2/promise` pool, parameterized `query()`, and `withTransaction()`.
- `server/src/db/migrate.js` — MySQL migration runner tracking `schema_migrations`.
- `server/src/db/seed.js` — Idempotent seed runner for default departments and optional env-configured admin user.
- `server/migrations/001_initial_schema.sql` — Initial tables (`departments`, `staff_users`, `queue_counters`, `tokens`, `audit_logs`).
- `server/src/middleware/auth.js` — JWT `authenticate` and role-based `authorize(...roles)` middleware.
- `server/src/middleware/validate.js` — Zod validation middleware for `body`, `params`, `query`.
- `server/src/middleware/errorHandler.js` — `notFoundHandler` and centralized `errorHandler`.
- `server/src/validators/auth.validator.js` — Zod schemas for login and staff user management.
- `server/src/validators/department.validator.js` — Zod schemas for department creation/updates.
- `server/src/services/audit.service.js` — PII-redacting `recordAuditLog` helper supporting transactions.
- `server/src/services/auth.service.js` — Staff login, current user lookup, transactional staff creation/status updates.
- `server/src/services/department.service.js` — Public/admin department queries and transactional mutations.
- `server/src/controllers/auth.controller.js` — HTTP handlers for `/api/auth/*` and `/api/staff/*`.
- `server/src/controllers/department.controller.js` — HTTP handlers for `/api/departments/*`.
- `server/src/routes/health.routes.js`, `auth.routes.js`, `department.routes.js` — Route definitions.
- `server/src/socket/sanitizer.js` & `index.js` — Allowlist-sanitized Socket.IO server (`queue:all`, `department:<id>`).
- `server/src/utils/errors.js` & `logger.js` — `AppError` subclasses and PII-redacting JSON logger.

### Frontend (`client/`)
- `client/vite.config.js` — Vite + React + Tailwind v4 plugin configuration.
- `client/src/App.jsx` — Top navigation shell and routes (`/`, `/login`, `/staff`).
- `client/src/context/AuthContext.jsx` — Session storage auth wrapper.
- `client/src/services/api.js` — REST helpers (`loginStaff`, `fetchCurrentStaff`, `fetchDepartments`, `fetchAllDepartments`, `createDepartment`, `updateDepartment`, `fetchStaffUsers`, `createStaffUser`, `updateStaffStatus`).
- `client/src/services/socket.js` — Socket.IO client singleton.
- `client/src/pages/PublicQueuePage.jsx` — Public live queue display scaffold with API/Socket status.
- `client/src/pages/StaffLoginPage.jsx` — Staff sign-in form wired to `POST /api/auth/login`.
- `client/src/pages/StaffDashboardPage.jsx` — Role-verified staff console with admin department & staff management.

## Dependencies Between Major Modules
- `server/src/app.js` -> `routes/*`, `services/auth.service.js`, `services/department.service.js`, `middleware/errorHandler.js`
- `auth.service.js` / `department.service.js` -> `config/db.js`, `services/audit.service.js`, `utils/errors.js`
- `client/src/pages/StaffLoginPage.jsx` -> `services/api.js`, `context/AuthContext.jsx`
- `client/src/pages/StaffDashboardPage.jsx` -> `services/api.js`, `context/AuthContext.jsx`
