# Architecture

## Workspace Layout
- `server/` — Node.js + Express + Socket.IO + MySQL backend (`ESM`)
- `client/` — React 19 + Vite 6 + Tailwind CSS v4 frontend (`ESM`)
- `project-memory/` — Persistent engineering memory

## Frontend Architecture
- **Entry & Routing:** `client/src/main.jsx` -> `client/src/App.jsx` (`BrowserRouter` with `/`, `/login`, `/staff`)
- **State & Auth:** `client/src/context/AuthContext.jsx` stores session metadata in `sessionStorage`; authorization is always enforced on the backend.
- **Communication:**
  - REST client (`client/src/services/api.js`) with typed `ApiError`
  - Socket.IO singleton (`client/src/services/socket.js`) connecting to `VITE_SOCKET_URL`

## Backend Architecture
- **App Factory vs. Entrypoint:** `server/src/app.js` exports `createApp()` for isolated HTTP testing; `server/src/server.js` validates environment config (`loadEnv`), initializes the MySQL pool, mounts Socket.IO, and handles graceful shutdown.
- **Middleware Pipeline:** `helmet()` -> `cors({ origin: CLIENT_ORIGIN })` -> `express.json()` -> `/api/*` routes -> `notFoundHandler` -> `errorHandler`.
- **Validation & Auth:**
  - `server/src/middleware/validate.js` validates `body`, `params`, and `query` with Zod schemas.
  - `server/src/middleware/auth.js` verifies JWT Bearer tokens (`authenticate`) and enforces role membership (`authorize(...roles)`).
- **Logging & Errors:** `server/src/utils/logger.js` outputs structured JSON and recursively redacts PII/secret keys (`patient_phone`, `phone`, `password`, `authorization`, `jwt`, `secret`).

## Database Architecture
- **Engine & Driver:** MySQL 8.0 via `mysql2/promise` (`server/src/config/db.js`)
- **Query & Transaction Pattern:** Parameterized queries (`query()`) and explicit transaction wrapper (`withTransaction()`).
- **Migrations:** SQL migration runner (`server/src/db/migrate.js`) tracking applied files in `schema_migrations`.

## Socket.IO Architecture
- `server/src/socket/index.js` manages `queue:all` and `department:<id>` rooms with deduplicated multi-room emits (`emitPublicQueueUpdate`).
- `server/src/socket/sanitizer.js` enforces an explicit allowlist (`sanitizePublicToken`, `sanitizePublicQueuePayload`) so `patient_phone`, `patient_name`, `notes`, and unapproved fields are never emitted on public channels.

## Data Flow
`Client -> Express Route (Zod Validation + JWT/RBAC) -> Controller -> Service (withTransaction) -> MySQL -> emitPublicQueueUpdate (Allowlist Sanitized)`
