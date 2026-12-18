# API Reference

> **Runtime Note (2026-12-18):** Live DB `mediqueue` is at migration `004`. Milestone 3B endpoints/behaviors (`preferredDoctorId`/`assignedDoctorId` on `POST /api/tokens`, `PATCH /api/tokens/:id/reassign`, `GET /api/tokens/:id/reassignments`, doctor isolation, and `/staff` Socket.IO namespace) are implemented in code and verified against isolated MySQL (`005_workstream3_assignment.sql` not yet applied live).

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
- **Query:** `branchId?`, `departmentId?`, `assignedDoctorId?`, `reassignmentRequired?`, `status?`, `date?` (`YYYY-MM-DD`; doctors are department-scoped and restricted to their own `doctor_profiles.id` queue in `multi_doctor` departments)
- **Response (`200 OK`):** `{ tokens: [...] }`

### `POST /api/tokens`
- **Auth:** `authenticate` + `authorize('admin', 'receptionist')` (branch-scoped)
- **Request Body:** `{ branchId?, departmentId, patientName, patientPhone, priority?, preferredDoctorId?, assignedDoctorId?, notes? }` (`assignedDoctorId` receptionist/admin override preserves `preferredDoctorId`; `is_accepting_walk_ins = 0` enforced for both preferred and manual override; `'busy'` allowed explicitly, excluded from auto-assign; `multi_doctor` requires eligible doctor when auto-assigning)
- **Response (`201 Created`):** `{ token }` (runs inside `withTransaction` in canonical lock order `departments` -> `doctor_profiles` -> `queue_counters` -> `tokens`, records `TOKEN_ISSUED` audit log, emits sanitized `queue:token_issued`)

### `POST /api/tokens/call-next`
- **Auth:** `authenticate` + `authorize('admin', 'receptionist', 'doctor')` (branch-scoped)
- **Request Body:** `{ branchId?, departmentId, doctorId? }` (doctor callers must have `availability_status = 'available'`; `multi_doctor` filters by canonical `doctor_profiles.id` and `reassignment_required = 0`, and requires `doctorId` for receptionists/admins)
- **Response (`200 OK`):** `{ token }`

### `PATCH /api/tokens/:id/status`
- **Auth:** `authenticate` + `authorize('admin', 'receptionist', 'doctor')`
- **Request Body:** `{ status, notes? }` (`assignedDoctorId` bypass forbidden/400; `receptionist` receives `403` on `in_consultation`/`completed`; `reassignment_required = 1` blocks progression except `cancelled`; doctors cannot alter another doctor's token)
- **Response (`200 OK`):** `{ token }`

### `PATCH /api/tokens/:id/reassign`
- **Auth:** `authenticate` + `authorize('admin', 'receptionist')` (`doctor` receives `403`)
- **Request Body:** `{ toDoctorId, reason }`
- **Response (`200 OK`):** `{ token, reassignment }` (preserves `preferred_doctor_id`, transitions `called -> waiting` & clears `called_at`, clears `reassignment_required`, inserts immutable `token_reassignments` + `TOKEN_REASSIGNED` audit, emits sanitized `queue:token_updated`)

### `GET /api/tokens/:id/reassignments`
- **Auth:** `authenticate` + `authorize('admin', 'receptionist', 'doctor')` (doctors in `multi_doctor` restricted to assigned/historical tokens)
- **Response (`200 OK`):** `{ reassignments: [...] }`
