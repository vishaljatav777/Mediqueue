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
- **App Factory vs. Entrypoint:** `server/src/app.js` exports `createApp()` for isolated HTTP testing; `server/src/server.js` validates environment config (`loadEnv`, including IANA `HOSPITAL_TIMEZONE` and `DEFAULT_BRANCH_CODE`), initializes the MySQL pool, mounts Socket.IO, and handles graceful shutdown.
- **Middleware Pipeline:** `helmet()` -> `cors({ origin: CLIENT_ORIGIN })` -> `express.json()` -> `/api/*` routes -> `notFoundHandler` -> `errorHandler`.
- **Validation, Auth & Branch Context:**
  - `server/src/middleware/validate.js` validates `body`, `params`, and `query` with Zod schemas.
  - `server/src/middleware/auth.js` verifies JWT signature + `tv` claim and queries MySQL on every authenticated request (`is_active`, `branch_is_active`, `token_version`) with zero caching (`authenticate`), then enforces role membership (`authorize(...roles)`).
  - `server/src/services/branch.service.js` and `server/src/utils/timezone.js` isolate queries/mutations by `branch_id` and derive hospital-local `queue_date` (`Asia/Kolkata` for Branch `1` `MAIN`) using one consistent transaction timestamp.
- **Logging & Errors:** `server/src/utils/logger.js` outputs structured JSON and recursively redacts PII/secret keys (`patient_phone`, `phone`, `password`, `authorization`, `jwt`, `secret`).

## Database Architecture
- **Engine & Driver:** MySQL 8.0 via `mysql2/promise` (`server/src/config/db.js`). Live DB `mediqueue` is currently at migration `004`; `005_workstream3_assignment.sql` is authored and verified in isolated MySQL.
- **Query & Transaction Pattern:** Parameterized queries (`query()`) and explicit transaction wrapper (`withTransaction()` with bounded `ER_LOCK_DEADLOCK` retries). Canonical lock order across services: `branches` -> `departments` (`FOR UPDATE OF d`) -> `doctor_profiles` (sorted ascending ID) -> `queue_counters` -> `tokens` (`ORDER BY id ASC FOR UPDATE`) -> `token_reassignments` -> `audit_logs`.
- **Migrations:** Partial-safe SQL migrations (`001`–`005`) applied via `server/src/db/migrate.js` tracking `schema_migrations`.

## Socket.IO Architecture
- `server/src/socket/index.js` keeps public rooms (`queue:all`, `department:<id>`) and adds the authenticated `/staff` namespace (`createSocketAuthMiddleware` validating JWT signature, `tv`, `isActive`, and `branchIsActive` against MySQL and joining `staff:branch:<branchId>` rooms for `staff:reassignment_required` alerts).
- `server/src/socket/sanitizer.js` enforces an explicit allowlist (`sanitizePublicToken`, `sanitizePublicQueuePayload`) exposing `reassignmentRequired` boolean only — never `patient_phone`, `patient_name`, `notes`, `preferredDoctorId`, or `reassignment_reason`.

## Data Flow
`Client -> Express Route (Zod Validation + JWT/RBAC) -> Controller -> Service (withTransaction) -> MySQL -> emitPublicQueueUpdate (Allowlist Sanitized)`
