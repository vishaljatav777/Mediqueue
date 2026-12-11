# Stabilization Test Plan — Final Verification Suite

**Date:** 2026-12-11  
**Scope:** Automated verification for Stabilization Fixes 1–5, including deliberate `staff_users.id` vs `doctor_profiles.id` offset validation, strict branch context isolation (REST + Socket.IO), DB-backed JWT revocation, token status RBAC matrix, real-MySQL concurrency, and Playwright E2E.

---

## Existing Test & Verification Evidence (Accurate Baseline)

| Layer | Suite / Check | Execution Mode | Current Result |
| --- | --- | --- | --- |
| Automated Backend CI | `server/tests/*.test.js` (`node --test`) | Injected DB/transaction stubs | **24/24 passing** |
| Automated Frontend CI | `client/tests/*.test.jsx` (`vitest run`) | `jsdom` + mocked `fetch` & Socket.IO | **3/3 passing** |
| Production Bundle | `npm --prefix client run build` (`vite build`) | Vite build | **Passing** |
| Separate Live Verification (2026-12-11) | Ad-hoc `live-e2e.mjs` against local MySQL 8.0 + Express + `socket.io-client` | Real MySQL + real HTTP + real Socket.IO | **Passed** (`concurrentSequences: [1, 2]`, `emergency` priority, 5 PII-safe Socket.IO events, `audit_logs` verified, QA rows cleaned up) |
| Browser Automation | `chrome_devtools` (`list_pages`) | Chrome remote debugging | **Unavailable** (`ENOENT` on `DevToolsActivePort`) |

---

## 1. Unit & Route Contract Tests (`server/tests/*.test.js`)

1. **Doctor ID Separation (`staff_users.id !== doctor_profiles.id`):**
   - Configure stub where Doctor A has `staff_users.id = 20` and `doctor_profiles.id = 2`, while Doctor B has `staff_users.id = 2` and `doctor_profiles.id = 9` (deliberate ID cross-overlap!).
   - Verify `callNextToken` and `updateTokenStatus` resolve `resolveDoctorAccount(20) -> doctorProfileId: 2` and **never** allow Doctor B (`req.user.id = 2`) to access tokens with `assigned_doctor_id = 2`!
2. **Token Status & Reassignment Authorization Matrix:**
   - Verify `receptionist` receives `403` on `called -> in_consultation` and `in_consultation -> completed`.
   - Verify `doctor` receives `403` on `cancelled`, `called -> waiting`, `skipped -> waiting` (Re-queue), and `assignedDoctorId` reassignment.
   - Verify `doctor` receives `403` when mutating a token owned by another `doctor_profiles.id`.
3. **DB-Backed Auth Revocation (No Cache):**
   - Verify `authenticate` queries `findStaffAuthState` on every request, rejects missing `tv` (`401`), mismatched `token_version` (`401`), inactive staff (`403`), and inactive branch (`403`).
4. **Branch Context Validation & IANA Timezone:**
   - Verify `loadEnv` rejects invalid `HOSPITAL_TIMEZONE`.
   - Verify `resolvePublicBranchContext` rejects unknown/inactive `branchCode`/`branchId` with `404`.
   - Verify `formatQueueDate` resets at local midnight (`18:29:59Z` vs `18:30:01Z` in `Asia/Kolkata`) and does not reset at `00:00Z`.

---

## 2. Real-MySQL Integration Suite (`server/tests/integration/*.db.test.js`)

### Isolation & Migration Guards
- Require explicit `TEST_DB_NAME` (e.g., `mediqueue_test`) and abort if `TEST_DB_NAME === DB_NAME`.
- Test pre-populated `001_initial_schema.sql` -> `002_stabilization.sql` migration: verify `branch_id = 1` backfill, `doctor_profiles` backfill, and `tokens.assigned_doctor_id` remapping from `staff_users.id` to `doctor_profiles.id`.

### Required Real-MySQL Integration Cases

1. **Deliberate `staff_users.id` vs `doctor_profiles.id` Offset Test:**
   - Insert non-doctor `staff_users` first (pushing doctor `staff_users.id` to e.g. `10`, `11`) and set `doctor_profiles` `AUTO_INCREMENT` offset (e.g. `doctor_profiles.id = 50`, `51`) so `staff_users.id` and `doctor_profiles.id` are completely different numbers (and add an extra doctor whose `staff_users.id` matches nothing in `doctor_profiles.id`).
   - Issue tokens assigned to `doctor_profiles.id = 50` and `51`; verify Doctor (`req.user.id = 10`) calls and completes ONLY `assigned_doctor_id = 50`, while passing `req.user.id = 10` as `assignedDoctorId` in receptionist assignment fails `404` (because `10` is not a valid `doctor_profiles.id`).

2. **Strict Branch Context Isolation (Staff, Public, Tracking & Composite FKs):**
   - Seed Branch 1 (`MAIN`, `Asia/Kolkata`) and Branch 2 (`WEST`, `America/New_York`), each with a `GEN` department.
   - Verify both branches issue `GEN-001` on the same `queue_date` without unique-key collision.
   - Verify Branch 1 receptionist/doctor/admin cannot view, issue, call, track (`GET /api/tokens/track?branchCode=MAIN` cannot see Branch 2 `GEN-001`), or assign Branch 2 departments/doctors/tokens (`403`/`404`).
   - Verify arbitrary client `?branchId=2` on staff routes is rejected (`403`), and unknown `?branchCode=FAKE` on public routes returns `404`.
   - Verify DB composite FK rejects inserting `tokens` with Branch 1's `department_id` and `branch_id = 2`.

3. **Concurrent Token Generation (`issueToken` + `queue_counters` `FOR UPDATE`):**
   - Fire `Promise.all` of 15 concurrent `POST /api/tokens` requests in Branch 1 `GEN`.
   - **Assert:** All 15 return `201`, contiguous `sequenceNumber` `[1..15]`, zero `ER_DUP_ENTRY`, `queue_counters.last_seq === 15`, PII-free `audit_logs`.

4. **Multi-Doctor `call-next` Isolation & Concurrency Race:**
   - Configure `CARD` as `multi_doctor` with `doctor_profiles.id = 50` and `51`.
   - Doctor 50 calls `call-next` -> pulls only `assigned_doctor_id = 50`, ignores `emergency` token assigned to Doctor 51 and unassigned tokens; second call returns `404`.
   - Receptionist `call-next` without `doctorId` in `multi_doctor` returns `400`/`409`; with `doctorId: 51` calls Doctor 51's token.
   - In `single_doctor` department with 1 waiting token, `Promise.all` of 2 simultaneous `call-next` calls yields exactly 1 `200` and 1 `404`.

5. **Reassignment & Status Authorization Concurrency:**
   - Receptionist reassigns token from Doctor 51 to Doctor 50 concurrently with Doctor 51 calling `in_consultation` -> `FOR UPDATE` serializes cleanly; `TOKEN_REASSIGNED` audit entry records previous/new `doctor_profiles.id`.
   - Doctor attempting `assignedDoctorId` reassignment, `cancelled`, or `Re-queue` (`skipped -> waiting`) returns `403`.
   - Receptionist attempting `in_consultation` or `completed` returns `403`.

6. **Transaction Rollback Verification:**
   - Force mid-transaction failure after `queue_counters` increment -> verify `last_seq` rolls back, zero orphaned `tokens`, zero Socket.IO events emitted.

7. **DB-Backed JWT Revocation (Immediate / Zero Cache):**
   - Deactivate active staff -> immediate next request with existing JWT returns `403`.
   - Execute `POST /api/auth/logout-all` and `POST /api/staff/:id/revoke-tokens` -> prior JWT returns `401` immediately; new login (`tv` incremented) succeeds.

8. **Branch-Scoped Socket.IO Subscribe / Unsubscribe & PII Sanitization:**
   - Connect Branch 1 client (`branchCode=MAIN`) and Branch 2 client (`branchCode=WEST`).
   - Emit token update in Branch 2 -> Branch 1 client receives **zero** events.
   - Branch 1 client emits `queue:subscribe(branch2DeptId)` -> rejected/ignored (cannot subscribe cross-branch).
   - Branch 1 client emits `queue:subscribe(branch1Dept1)` (receives dept 1 only) -> emits `queue:unsubscribe(branch1Dept1)` -> verify client rejoins `branch:1:all` and receives dept 2 updates in Branch 1.
   - Assert zero `patient_phone`, `patientPhone`, `patient_name`, `patientName`, or `notes` in all Socket.IO payloads.

---

## 3. Playwright Headless Browser E2E Suite (`client/e2e/*.spec.js`)

- Runs headless Chromium (`@playwright/test`) against live `server/` (`TEST_DB_NAME`) and `client/` on Desktop (`1280x800`) and Mobile (`390x844`).
- Covers:
  1. Receptionist login, token issuance, `Call Next`, `Skip / No-Show`, `Re-queue`, and status transitions.
  2. Dual-context real-time Public Queue Board updates without refresh, department filter toggle back to "All Departments" (verifying Socket.IO room rejoin), and token position tracking with zero PII in DOM/WebSocket frames.
  3. RBAC enforcement, error/loading states, and mobile viewport layout without horizontal overflow.
