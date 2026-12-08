# File Map

## Important Folders
- `project-memory/` — Persistent engineering memory documents.
- `server/` — Node.js + Express + Socket.IO + MySQL backend.
- `server/migrations/` — Numbered SQL schema migrations.
- `server/tests/` — Automated backend tests (`node --test`).
- `client/` — React + Vite + Tailwind CSS frontend.

## Important Source Files

### Root
- `package.json` — Convenience npm scripts (`dev:server`, `dev:client`, `test:server`, `build:client`, `migrate`).
- `.gitignore` — Excludes `node_modules/`, `.env*`, build outputs, and logs.

### Backend (`server/`)
- `server/src/server.js` — Process entrypoint; validates env, initializes DB pool + Socket.IO, handles shutdown.
- `server/src/app.js` — Express app factory (`createApp`) with `helmet`, `cors`, JSON parsing, routes, and error middleware.
- `server/src/config/env.js` — Zod schema validation for environment variables and JWT config.
- `server/src/config/db.js` — `mysql2/promise` pool, parameterized `query()`, and `withTransaction()`.
- `server/src/db/migrate.js` — MySQL migration runner tracking `schema_migrations`.
- `server/migrations/001_initial_schema.sql` — Initial tables (`departments`, `staff_users`, `queue_counters`, `tokens`, `audit_logs`).
- `server/src/middleware/auth.js` — JWT `authenticate` and role-based `authorize(...roles)` middleware.
- `server/src/middleware/validate.js` — Zod validation middleware for `body`, `params`, `query`.
- `server/src/middleware/errorHandler.js` — `notFoundHandler` and centralized `errorHandler`.
- `server/src/socket/sanitizer.js` — Allowlist sanitizer (`sanitizePublicToken`, `sanitizePublicQueuePayload`) stripping PII.
- `server/src/socket/index.js` — Socket.IO room setup (`queue:all`, `department:<id>`) and sanitized emitter.
- `server/src/routes/health.routes.js` — `GET /api/health` router.
- `server/src/utils/errors.js` — `AppError` subclasses (`400`, `401`, `403`, `404`, `409`).
- `server/src/utils/logger.js` — Structured JSON logger with recursive PII redaction.

### Frontend (`client/`)
- `client/vite.config.js` — Vite + React + Tailwind v4 plugin configuration.
- `client/src/App.jsx` — Top navigation shell and routes (`/`, `/login`, `/staff`).
- `client/src/context/AuthContext.jsx` — Session storage auth wrapper.
- `client/src/services/api.js` — Fetch wrapper (`apiRequest`, `fetchHealth`, `ApiError`).
- `client/src/services/socket.js` — Socket.IO client singleton.
- `client/src/pages/PublicQueuePage.jsx` — Public live queue display scaffold with API/Socket status.
- `client/src/pages/StaffLoginPage.jsx` — Staff login view scaffold.
- `client/src/pages/StaffDashboardPage.jsx` — Protected staff console scaffold.

## Dependencies Between Major Modules
- `server/src/server.js` -> `config/env.js`, `config/db.js`, `app.js`, `socket/index.js`
- `server/src/app.js` -> `routes/health.routes.js`, `middleware/errorHandler.js`
- `server/src/socket/index.js` -> `socket/sanitizer.js`, `utils/logger.js`
- `client/src/pages/PublicQueuePage.jsx` -> `services/api.js`, `services/socket.js`
- `client/src/pages/StaffDashboardPage.jsx` -> `context/AuthContext.jsx`
