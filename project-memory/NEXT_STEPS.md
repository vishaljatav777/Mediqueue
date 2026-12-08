# Next Steps

1. **Staff Authentication & RBAC Module:** Implement `auth` service/controller/routes (`POST /api/auth/login`, `GET /api/auth/me`) using `bcryptjs` + `jsonwebtoken`, department listing (`GET /api/departments`), and automated unit/integration tests.
2. **Database Bootstrap & Seeding:** Add an idempotent seed script (`departments` + initial `admin` via env config) and run `001_initial_schema.sql` against MySQL 8.0.
3. **Transactional Token & Queue Service:** Implement `POST /api/tokens` (locking `queue_counters` in `withTransaction`), `GET /api/queues/public`, and `PATCH /api/tokens/:id/status` with `audit_logs` writes and sanitized `emitPublicQueueUpdate` broadcasts.
4. **Frontend Dashboards & Live Queue UI:** Connect `StaffLoginPage`, Receptionist token issuance & queue control, Doctor consultation workflow, and real-time `PublicQueuePage` updates.
5. **Security & Concurrency Verification:** Add integration tests verifying transaction rollback, duplicate-free concurrent token numbering, RBAC boundaries (`receptionist` vs `doctor` vs `admin`), and Socket.IO PII sanitization.
