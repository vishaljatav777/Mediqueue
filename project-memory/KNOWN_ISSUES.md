# Known Issues

- **Local Port 5000 Occupied:** Starting `server/src/server.js` on default port `5000` encountered `EADDRINUSE :::5000` in this environment. Set an unused `PORT` in `server/.env` and matching `VITE_API_URL`/`VITE_SOCKET_URL` in `client/.env` before starting dev servers if port `5000` is occupied.
- **Standing Security Guardrails to Enforce During Implementation:**
  - Ensure public Socket.IO events never emit patient phone numbers or PII (`sanitizePublicToken` allowlist).
  - Ensure all token generation and queue state changes run inside MySQL transactions (`withTransaction`).
  - Ensure staff endpoints enforce JWT + RBAC (`authenticate`, `authorize`) on the backend.
