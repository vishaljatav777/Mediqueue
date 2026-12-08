# API Reference

## Conventions
- **Base Prefix:** `/api`
- **Auth:** `Authorization: Bearer <jwt>` + backend RBAC (`authorize(...roles)`) on all staff endpoints
- **Validation:** Zod validation middleware on `body`, `params`, and `query`
- **Error Format:** `{ "error": { "code": "<ERROR_CODE>", "message": "<Human message>", "details": [...] } }` (500 errors omit internal stack/details)

## Implemented Endpoints

### `GET /api/health`
- **Auth:** Public
- **Response (`200 OK`):**
  ```json
  {
    "status": "ok",
    "service": "mediqueue-server",
    "database": "connected | not_configured",
    "timestamp": "ISO-8601"
  }
  ```
- **Related Files:** `server/src/routes/health.routes.js`, `server/src/app.js`

## Planned Endpoints (Next)
- `POST /api/auth/login`, `GET /api/auth/me`
- `GET /api/departments`, `POST /api/departments` (`admin`)
- `GET /api/queues/public`, `GET /api/tokens/track` (public, PII-safe)
- `POST /api/tokens` (`receptionist`, `admin` — transactional)
- `PATCH /api/tokens/:id/status` (`doctor`, `receptionist`, `admin` — transactional + audit log + sanitized Socket.IO broadcast)
