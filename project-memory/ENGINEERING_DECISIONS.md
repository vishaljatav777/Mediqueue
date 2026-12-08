# Engineering Decisions

## 2026-12-08 — Initialize Persistent Project Memory
- **Decision:** Created `/project-memory/` documentation baseline in an empty workspace before writing application code.
- **Reason:** Establish memory-first workflow and capture confirmed stack and security constraints without inventing unimplemented code or schemas.
- **Alternatives Considered:** Waiting until scaffolding is complete (rejected so session continuity starts immediately).
- **Files Affected:** `project-memory/*.md`
- **Consequences:** All future tasks can follow the Memory-First Workflow immediately.

## 2026-12-08 — Separate `server/` and `client/` Packages with Root Runner Scripts
- **Decision:** Structured MediQueue as independent `server/` (ESM) and `client/` (Vite + React + Tailwind v4) packages orchestrated by convenience scripts in root `package.json`.
- **Reason:** Avoids npm workspace hoisting issues across frontend/backend dependencies while keeping single-command dev/test/build scripts at the root.
- **Alternatives Considered:** npm workspaces monorepo (rejected for unnecessary hoisting complexity at this stage).
- **Files Affected:** `package.json`, `server/package.json`, `client/package.json`
- **Consequences:** `server/` and `client/` maintain clean dependency boundaries and independent build/test pipelines.

## 2026-12-08 — Allowlist Socket.IO Sanitizer & `queue_counters` Sequence Table
- **Decision:** Used an explicit allowlist (`sanitizePublicToken`) for all public Socket.IO payloads, and added a dedicated `queue_counters` table (`(department_id, queue_date)`) for transactional token numbering.
- **Reason:** Allowlisting prevents accidental PII leaks (such as `patient_phone` or clinical `notes`) even if new columns are added later; `queue_counters` enables row-level locking without scanning `tokens` or risking duplicate sequence numbers under concurrency.
- **Alternatives Considered:** Blocklist-based field deletion (unsafe for future schema additions) and `MAX(sequence_number) + 1` on `tokens` (prone to race conditions/phantom reads).
- **Files Affected:** `server/src/socket/sanitizer.js`, `server/migrations/001_initial_schema.sql`
- **Consequences:** All real-time public events and token issuance paths have clear, testable invariants.

## 2026-12-08 — Strict Token State Machine & Doctor Department Scoping
- **Decision:** Enforced an explicit `ALLOWED_STATUS_TRANSITIONS` state machine and `DOCTOR_ALLOWED_TARGET_STATUSES` + `departmentId` scope checks inside `token.service.js` transactions.
- **Reason:** Prevents invalid/out-of-order queue mutations (e.g., modifying `completed` or `cancelled` tokens) and ensures doctors only advance tokens within their assigned clinical department.
- **Alternatives Considered:** Allowing free-form status updates on `PATCH /api/tokens/:id/status` (rejected due to data integrity and auditability risks).
- **Files Affected:** `server/src/services/token.service.js`, `server/tests/token.service.test.js`
- **Consequences:** All queue transitions are atomic, auditable, and safe under concurrent staff actions.
