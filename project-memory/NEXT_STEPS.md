# Next Steps

1. **Transactional Token & Queue Service:** Implement `POST /api/tokens` (locking `queue_counters` in `withTransaction`), `GET /api/queues/public`, `GET /api/tokens/track` (PII-safe), and `PATCH /api/tokens/:id/status` with `audit_logs` writes and sanitized `emitPublicQueueUpdate` broadcasts.
2. **Token & Queue Automated Tests:** Test transactional token numbering, status transition rules, doctor/receptionist RBAC boundaries, audit trail inserts, and Socket.IO PII sanitization.
3. **Frontend Queue & Token Views:** Build Receptionist token issuance & call-next controls, Doctor consultation workflow, and real-time `PublicQueuePage` token board subscribed to Socket.IO updates.
4. **End-to-End Verification:** Verify live API + Socket.IO + MySQL flow across public display, receptionist, and doctor roles.
