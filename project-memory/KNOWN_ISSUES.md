# Known Issues

- **Live Mutating Auth Endpoints Pending Manual Test:** Migration `003_workstream2_auth.sql` and `004_workstream3_doctors.sql` are applied on live `mediqueue`; read-only checks on port `5000` passed (`GET /api/health`, `/api/departments`, `/api/auth/me`, `/api/doctors`, `/api/tokens`), while full mutating session-revocation lifecycle (`logout`, `logout-all`, `change-password`, `revoke-tokens`, deactivation) is verified in isolated DB integration tests (`workstream2.db.test.js`).
- **Workstream 2 Session Behavior:** `POST /api/auth/logout` revokes all active sessions for the staff account via `token_version` (consistent with `POST /api/auth/logout-all`). Legacy pre-003 JWTs without `tv` return `401`, requiring staff re-login.
- **Pending Live Migration `005_workstream3_assignment.sql`:** Pre-005 backup (`C:\Project\Mediqueue\backups\mediqueue_pre_005_2026-12-18_11-36-00.sql`) and isolated rehearsal of `005_workstream3_assignment.sql` passed cleanly, but `005` has **NOT yet been applied** to live `mediqueue` (still at `004`). Restart/exercise of Milestone 3B routes on live port `5000` must wait until `005` is applied live.
- **Pending Frontend & Public Socket Cleanup:** Frontend UI workflows for doctor management/assignment (`Milestone 3C`), public Socket.IO `queue:unsubscribe` / branch room scoping, and Playwright E2E tests remain pending.
- **Timezone Cutover Window:** `002_stabilization.sql` initialized Branch `1` (`MAIN`) as `'UTC'` before it was switched to `'Asia/Kolkata'`. Any future branch timezone change must also occur outside the `00:00 UTC .. local midnight` overlap window.
- **Chrome Remote Debugging Disabled (`DevToolsActivePort` missing):** Automated `browser` subagent verification could not connect to Chrome (`ENOENT` on `C:\Users\visha\AppData\Local\Google\Chrome\User Data\DevToolsActivePort`).
- **Standing Security Guardrails to Enforce During Implementation:**
  - Ensure public Socket.IO events never emit patient phone numbers or PII (`sanitizePublicToken` allowlist).
  - Ensure all token generation and queue state changes run inside MySQL transactions (`withTransaction`).
  - Ensure staff endpoints enforce JWT + RBAC (`authenticate`, `authorize`) on the backend.
