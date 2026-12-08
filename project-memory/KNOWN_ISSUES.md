# Known Issues

- **Local `.env` Not Created:** `server/.env` and `client/.env` are excluded from Git; developers must copy `.env.example` files and configure local MySQL credentials and `JWT_SECRET` before running `npm run migrate` or `npm run dev:server`.
- **Database Migration Not Yet Applied:** `server/migrations/001_initial_schema.sql` has been authored and reviewed, but has not yet been executed against a live MySQL server in this environment.
- **Standing Security Guardrails to Enforce During Implementation:**
  - Ensure public Socket.IO events never emit patient phone numbers or PII (`sanitizePublicToken` allowlist).
  - Ensure all token generation and queue state changes run inside MySQL transactions (`withTransaction`).
  - Ensure staff endpoints enforce JWT + RBAC (`authenticate`, `authorize`) on the backend.
