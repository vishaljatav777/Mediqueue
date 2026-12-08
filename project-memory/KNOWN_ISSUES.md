# Known Issues

- **Admin Bootstrap Pending Local Env:** `server/src/db/seed.js` requires `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` in `server/.env` to create an initial `admin` account; until configured, default departments are seeded without an admin user.
- **Standing Security Guardrails to Enforce During Implementation:**
  - Ensure public Socket.IO events never emit patient phone numbers or PII (`sanitizePublicToken` allowlist).
  - Ensure all token generation and queue state changes run inside MySQL transactions (`withTransaction`).
  - Ensure staff endpoints enforce JWT + RBAC (`authenticate`, `authorize`) on the backend.
