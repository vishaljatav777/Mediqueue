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
- **Auth:** Public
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

## Planned Endpoints (Next)
- `GET /api/queues/public` & `GET /api/tokens/track` (public, PII-safe)
- `POST /api/tokens` (`receptionist`, `admin` — transactional)
- `PATCH /api/tokens/:id/status` (`doctor`, `receptionist`, `admin` — transactional + audit log + sanitized Socket.IO broadcast)
