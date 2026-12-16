# API Reference

> **Runtime Note (2026-12-11):** Live DB `mediqueue` is at migration `003` (WS1 & WS2 active on port `5000`). Read-only health/auth checks passed; live mutating auth endpoints (`login`, `logout`, `logout-all`, `change-password`, `PATCH /api/staff/:id/password`, `revoke-tokens`, `PATCH /api/staff/:id/status`) have not yet been manually tested against live `mediqueue` (verified on isolated DB in `workstream2.db.test.js`).

## Conventions
- **Base Prefix:** `/api`
- **Auth:** `Authorization: Bearer <jwt>` + DB-verified `token_version` / `is_active` / `branch_is_active` + backend RBAC (`authorize(...roles)`) on all staff endpoints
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
- **Response (`200 OK`):** `{ token, user }` (JWT embeds `tv: token_version` and `branchId`; never includes `password_hash`)
- **Files:** `server/src/routes/auth.routes.js`, `server/src/controllers/auth.controller.js`, `server/src/services/auth.service.js`, `server/src/validators/auth.validator.js`

### `GET /api/auth/me`
- **Auth:** `authenticate` (DB-verified `is_active`, `branch_is_active`, and `token_version`)
- **Response (`200 OK`):** `{ user }`

### `POST /api/auth/logout`
- **Auth:** `authenticate`
- **Response (`200 OK`):** `{ message }` (increments `token_version` and records `STAFF_LOGOUT` in `withTransaction`, immediately revoking all active sessions for that staff account, consistent with `POST /api/auth/logout-all`)

### `POST /api/auth/logout-all`
- **Auth:** `authenticate`
- **Response (`200 OK`):** `{ message }` (increments `token_version` in `withTransaction`, revoking all active sessions; records `STAFF_LOGOUT_ALL`)

### `POST /api/auth/change-password`
- **Auth:** `authenticate`
- **Request Body:** `{ currentPassword, newPassword }`
- **Response (`200 OK`):** `{ message }` (updates `password_hash` and increments `token_version` in `withTransaction`; records `STAFF_PASSWORD_CHANGED`)

### `GET /api/staff`
- **Auth:** `authenticate` + `authorize('admin')`
- **Response (`200 OK`):** `{ staff: [...] }`

### `POST /api/staff`
- **Auth:** `authenticate` + `authorize('admin')`
- **Request Body:** `{ fullName, email, password, role, departmentId? (required for doctor), specialization?, qualification?, roomNumber? }`
- **Response (`201 Created`):** `{ user }` (creates linked `doctor_profiles` row atomically when `role = 'doctor'`)

### `PATCH /api/staff/:id/status`
- **Auth:** `authenticate` + `authorize('admin')`
- **Request Body:** `{ isActive }` (self-deactivation blocked with `409 Conflict`; increments `token_version` atomically)
- **Response (`200 OK`):** `{ user }`

### `PATCH /api/staff/:id/password`
- **Auth:** `authenticate` + `authorize('admin')` (branch-scoped)
- **Request Body:** `{ newPassword }`
- **Response (`200 OK`):** `{ user }` (updates `password_hash` and increments `token_version`; records `STAFF_PASSWORD_RESET`)

### `POST /api/staff/:id/revoke-tokens`
- **Auth:** `authenticate` + `authorize('admin')` (branch-scoped)
- **Response (`200 OK`):** `{ message }` (increments `token_version`; records `STAFF_TOKENS_REVOKED`)

### `GET /api/departments`
- **Auth:** Public
- **Query:** `branchId?`, `branchCode?` (defaults to `DEFAULT_BRANCH_CODE`)
- **Response (`200 OK`):** `{ branch, departments: [...] }` (active departments for resolved branch)
- **Files:** `server/src/routes/department.routes.js`, `server/src/controllers/department.controller.js`, `server/src/services/department.service.js`, `server/src/validators/department.validator.js`

### `GET /api/departments/all`
- **Auth:** `authenticate` + `authorize('admin')` (branch-scoped)
- **Response (`200 OK`):** `{ departments: [...] }` (active + inactive)

### `GET /api/departments/:id/doctors`
- **Auth:** `authenticate` + `authorize('admin', 'receptionist', 'doctor')` (branch-scoped)
- **Response (`200 OK`):** `{ doctors: [...] }` (canonical `id = doctor_profiles.id`, `staffUserId = staff_users.id`)

### `GET /api/doctors`
- **Auth:** `authenticate` + `authorize('admin', 'receptionist', 'doctor')` (branch-scoped)
- **Query:** `branchId?`, `departmentId?`, `availabilityStatus?`, `includeInactive?` (`admin` only)
- **Response (`200 OK`):** `{ doctors: [...] }`
- **Files:** `server/src/routes/doctor.routes.js`, `server/src/controllers/doctor.controller.js`, `server/src/services/doctor.service.js`, `server/src/validators/doctor.validator.js`

### `GET /api/doctors/:id`
- **Auth:** `authenticate` + `authorize('admin', 'receptionist', 'doctor')` (branch-scoped)
- **Response (`200 OK`):** `{ doctor }`

### `PATCH /api/doctors/me/availability`
- **Auth:** `authenticate` + `authorize('doctor')` (uses resolved `doctor_profiles.id`)
- **Request Body:** `{ availabilityStatus, reason?, isAcceptingWalkIns? }`
- **Response (`200 OK`):** `{ doctor, flaggedTokensCount }` (unavailability/off-duty preserves `assigned_doctor_id` and flags tokens with `reassignment_required = 1`)

### `PATCH /api/doctors/:id/availability`
- **Auth:** `authenticate` + `authorize('admin', 'receptionist', 'doctor')` (`doctor` limited to own `doctor_profiles.id`)
- **Request Body:** `{ availabilityStatus, reason?, isAcceptingWalkIns? }`
- **Response (`200 OK`):** `{ doctor, flaggedTokensCount }`

### `PATCH /api/doctors/:id`
- **Auth:** `authenticate` + `authorize('admin')` (branch-scoped)
- **Request Body:** `{ departmentId?, specialization?, qualification?, roomNumber?, isAcceptingWalkIns?, isActive? }`
- **Response (`200 OK`):** `{ doctor }` (soft deactivation invalidates JWTs and preserves historical `doctor_profiles` & token links)

### `POST /api/departments`
- **Auth:** `authenticate` + `authorize('admin')` (branch-scoped)
- **Request Body:** `{ branchId?, code, name, assignmentMode? }` (`single_doctor` default | `multi_doctor`)
- **Response (`201 Created`):** `{ department }`

### `PATCH /api/departments/:id`
- **Auth:** `authenticate` + `authorize('admin')` (branch-scoped)
- **Request Body:** `{ name?, isActive?, assignmentMode? }`
- **Response (`200 OK`):** `{ department }`

### `GET /api/queues/public`
- **Auth:** Public
- **Query:** `branchId?`, `branchCode?`, `departmentId?`
- **Response (`200 OK`):** `{ branch, queueDate, tokens: [...] }` (allowlist-sanitized via `sanitizePublicToken`; zero PII)
- **Files:** `server/src/routes/token.routes.js`, `server/src/controllers/token.controller.js`, `server/src/services/token.service.js`, `server/src/validators/token.validator.js`

### `GET /api/tokens/track`
- **Auth:** Public (rate-limited: 60 requests / min per IP)
- **Query:** `branchId?`, `branchCode?`, `tokenNumber` (e.g., `GEN-001`)
- **Response (`200 OK`):** `{ token, aheadCount }` (allowlist-sanitized; zero PII)

### `GET /api/audit-logs`
- **Auth:** `authenticate` + `authorize('admin')` (branch-scoped)
- **Query:** `action?`, `entityType?`, `limit?` (`1..100`, default `50`), `offset?`
- **Response (`200 OK`):** `{ logs: [...] }` (metadata PII-redacted)
- **Files:** `server/src/routes/audit.routes.js`, `server/src/controllers/audit.controller.js`, `server/src/services/audit.service.js`, `server/src/validators/audit.validator.js`

### `GET /api/tokens`
- **Auth:** `authenticate` + `authorize('admin', 'receptionist', 'doctor')` (branch-scoped)
- **Query:** `branchId?`, `departmentId?`, `status?`, `date?` (`YYYY-MM-DD`; doctors with an assigned `departmentId` are scoped to their department)
- **Response (`200 OK`):** `{ tokens: [...] }`

### `POST /api/tokens`
- **Auth:** `authenticate` + `authorize('admin', 'receptionist')` (branch-scoped)
- **Request Body:** `{ branchId?, departmentId, patientName, patientPhone, priority?, notes? }`
- **Response (`201 Created`):** `{ token }` (runs inside `withTransaction` locking `departments` then `queue_counters`, records `TOKEN_ISSUED` audit log, emits sanitized `queue:token_issued`)

### `POST /api/tokens/call-next`
- **Auth:** `authenticate` + `authorize('admin', 'receptionist', 'doctor')` (branch-scoped)
- **Request Body:** `{ branchId?, departmentId }`
- **Response (`200 OK`):** `{ token }` (locks next waiting token by priority/sequence inside `withTransaction`, emits sanitized `queue:token_updated`; multi-doctor `doctor_profiles` isolation pending in Workstream 3)

### `PATCH /api/tokens/:id/status`
- **Auth:** `authenticate` + `authorize('admin', 'receptionist', 'doctor')`
- **Request Body:** `{ status, assignedDoctorId?, notes? }` (validates state machine transitions & doctor RBAC scope; records `TOKEN_STATUS_UPDATED` audit log; emits sanitized `queue:token_updated`)
- **Response (`200 OK`):** `{ token }`
