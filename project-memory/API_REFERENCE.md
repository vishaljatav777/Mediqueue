# API Reference

## Conventions
- **Base Prefix:** `/api`
- **Auth:** `Authorization: Bearer <jwt>` + backend RBAC (`authorize(...roles)`) on all staff endpoints
- **Validation:** Zod validation middleware on `body`, `params`, and `query`
- **Error Format:** `{ "error": { "code": "<ERROR_CODE>", "message": "<Human message>", "details": [...] } }`

## Implemented Endpoints

### `GET /api/health`
- **Auth:** Public
- **Response (`200 OK`):** `{ status, service, database, timestamp }`
- **Files:** `server/src/routes/health.routes.js`

### `POST /api/auth/login`
- **Auth:** Public (rate-limited: 20 requests / 15 min per IP)
- **Request Body:** `{ email, password }`
- **Response (`200 OK`):** `{ token, user }` (never includes `password_hash`)
- **Files:** `server/src/routes/auth.routes.js`, `server/src/controllers/auth.controller.js`, `server/src/services/auth.service.js`, `server/src/validators/auth.validator.js`

### `GET /api/auth/me`
- **Auth:** `authenticate` (any active staff role)
- **Response (`200 OK`):** `{ user }`

### `GET /api/staff`
- **Auth:** `authenticate` + `authorize('admin')`
- **Response (`200 OK`):** `{ staff: [...] }`

### `POST /api/staff`
- **Auth:** `authenticate` + `authorize('admin')`
- **Request Body:** `{ fullName, email, password, role, departmentId? }`
- **Response (`201 Created`):** `{ user }`

### `PATCH /api/staff/:id/status`
- **Auth:** `authenticate` + `authorize('admin')`
- **Request Body:** `{ isActive }` (self-deactivation blocked with `409 Conflict`)
- **Response (`200 OK`):** `{ user }`

### `GET /api/departments`
- **Auth:** Public
- **Response (`200 OK`):** `{ departments: [...] }` (active departments only)
- **Files:** `server/src/routes/department.routes.js`, `server/src/controllers/department.controller.js`, `server/src/services/department.service.js`, `server/src/validators/department.validator.js`

### `GET /api/departments/all`
- **Auth:** `authenticate` + `authorize('admin')`
- **Response (`200 OK`):** `{ departments: [...] }` (active + inactive)

### `POST /api/departments`
- **Auth:** `authenticate` + `authorize('admin')`
- **Request Body:** `{ code, name }`
- **Response (`201 Created`):** `{ department }`

### `PATCH /api/departments/:id`
- **Auth:** `authenticate` + `authorize('admin')`
- **Request Body:** `{ name?, isActive? }`
- **Response (`200 OK`):** `{ department }`

### `GET /api/queues/public`
- **Auth:** Public
- **Query:** `departmentId?`
- **Response (`200 OK`):** `{ queueDate, tokens: [...] }` (allowlist-sanitized via `sanitizePublicToken`; zero PII)
- **Files:** `server/src/routes/token.routes.js`, `server/src/controllers/token.controller.js`, `server/src/services/token.service.js`, `server/src/validators/token.validator.js`

### `GET /api/tokens/track`
- **Auth:** Public (rate-limited: 60 requests / min per IP)
- **Query:** `tokenNumber` (e.g., `GEN-001`)
- **Response (`200 OK`):** `{ token, aheadCount }` (allowlist-sanitized; zero PII)

### `GET /api/audit-logs`
- **Auth:** `authenticate` + `authorize('admin')`
- **Query:** `action?`, `entityType?`, `limit?` (`1..100`, default `50`), `offset?`
- **Response (`200 OK`):** `{ logs: [...] }` (metadata PII-redacted)
- **Files:** `server/src/routes/audit.routes.js`, `server/src/controllers/audit.controller.js`, `server/src/services/audit.service.js`, `server/src/validators/audit.validator.js`

### `GET /api/tokens`
- **Auth:** `authenticate` + `authorize('admin', 'receptionist', 'doctor')`
- **Query:** `departmentId?`, `status?`, `date?` (`YYYY-MM-DD`; doctors with an assigned `departmentId` are scoped to their department)
- **Response (`200 OK`):** `{ tokens: [...] }`

### `POST /api/tokens`
- **Auth:** `authenticate` + `authorize('admin', 'receptionist')`
- **Request Body:** `{ departmentId, patientName, patientPhone, priority?, notes? }`
- **Response (`201 Created`):** `{ token }` (runs inside `withTransaction` locking `queue_counters`, records `TOKEN_ISSUED` audit log, emits sanitized `queue:token_issued`)

### `POST /api/tokens/call-next`
- **Auth:** `authenticate` + `authorize('admin', 'receptionist', 'doctor')`
- **Request Body:** `{ departmentId }`
- **Response (`200 OK`):** `{ token }` (locks next waiting token by priority/sequence inside `withTransaction`, emits sanitized `queue:token_updated`)

### `PATCH /api/tokens/:id/status`
- **Auth:** `authenticate` + `authorize('admin', 'receptionist', 'doctor')`
- **Request Body:** `{ status, assignedDoctorId?, notes? }` (validates state machine transitions & doctor RBAC scope; records `TOKEN_STATUS_UPDATED` audit log; emits sanitized `queue:token_updated`)
- **Response (`200 OK`):** `{ token }`
