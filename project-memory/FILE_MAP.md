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
- `server/src/app.js` — Express app factory (`createApp`) mounting `/api/health`, `/api/auth`, `/api/staff`, `/api/departments`, `/api/queues`, `/api/tokens`, `/api/audit-logs`.
- `server/src/config/env.js` — Zod schema validation for environment variables and JWT config.
- `server/src/config/db.js` — `mysql2/promise` pool, parameterized `query()`, and `withTransaction()`.
- `server/src/db/migrate.js` — MySQL migration runner tracking `schema_migrations`.
- `server/src/db/seed.js` — Idempotent seed runner for default departments and optional env-configured admin user.
- `server/migrations/001_initial_schema.sql` — Initial tables (`departments`, `staff_users`, `queue_counters`, `tokens`, `audit_logs`).
- `server/src/middleware/auth.js` — JWT `authenticate` and role-based `authorize(...roles)` middleware.
- `server/src/middleware/validate.js` — Zod validation middleware for `body`, `params`, `query`.
- `server/src/middleware/rateLimit.js` — Sliding-window in-memory rate limiter (`429 RATE_LIMITED`).
- `server/src/middleware/errorHandler.js` — `notFoundHandler` and centralized `errorHandler`.
- `server/src/validators/auth.validator.js` — Zod schemas for login and staff user management.
- `server/src/validators/department.validator.js` — Zod schemas for department creation/updates.
- `server/src/validators/token.validator.js` — Zod schemas for token issuance, queue filters, tracking, call-next, and status updates.
- `server/src/validators/audit.validator.js` — Zod schemas for paginated audit log queries.
- `server/src/services/audit.service.js` — PII-redacting `recordAuditLog` and `listAuditLogs` helpers.
- `server/src/services/auth.service.js` — Staff login, current user lookup, transactional staff creation/status updates.
- `server/src/services/department.service.js` — Public/admin department queries and transactional mutations.
- `server/src/services/token.service.js` — Transactional token numbering (`queue_counters` lock), state-machine transitions, doctor department RBAC, PII-safe public queries, and Socket.IO broadcasts.
- `server/src/controllers/auth.controller.js`, `department.controller.js`, `token.controller.js`, `audit.controller.js` — HTTP handlers for `/api/*`.
- `server/src/routes/health.routes.js`, `auth.routes.js`, `department.routes.js`, `token.routes.js`, `audit.routes.js` — Route definitions.
- `server/src/socket/sanitizer.js` & `index.js` — Allowlist-sanitized Socket.IO server (`queue:all`, `department:<id>`).
- `server/src/utils/errors.js` & `logger.js` — `AppError` subclasses and PII-redacting JSON logger.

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
- `auth.service.js` / `department.service.js` / `token.service.js` -> `config/db.js`, `services/audit.service.js`, `utils/errors.js`
- `token.service.js` -> `socket/index.js`, `socket/sanitizer.js`
- `client/src/pages/PublicQueuePage.jsx` -> `services/api.js`, `services/socket.js`
- `client/src/pages/StaffLoginPage.jsx` -> `services/api.js`, `context/AuthContext.jsx`
- `client/src/pages/StaffDashboardPage.jsx` -> `services/api.js`, `services/socket.js`, `context/AuthContext.jsx`
