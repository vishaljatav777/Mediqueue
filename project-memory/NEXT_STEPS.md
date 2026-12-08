# Next Steps

1. **Live End-to-End Runtime Verification:** Configure `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` in `server/.env`, run `npm run seed`, start `server/` + `client/`, and verify live MySQL token concurrency, Socket.IO PII sanitization, and login/queue workflows.
2. **Admin Audit History Endpoint & View (Optional):** Add `GET /api/audit-logs` (`admin`-only, paginated) to inspect `audit_logs` in the Staff Console.
3. **Production Hardening:** Add rate limiting on `/api/auth/login`, `/api/tokens/track`, and graceful MySQL/Socket readiness checks before deployment.
