# Known Issues

- **Migration `004_workstream3_doctors.sql` Pending Approval:** Milestone 3A code (`auth.service.js`, `department.service.js`, `doctor.service.js`, `token.service.js`) queries `doctor_profiles`, `departments.assignment_mode`, and `tokens.reassignment_required` from `004_workstream3_doctors.sql`. Apply `004` to live `mediqueue` after backup & review before running live auth/doctor/token endpoints.
- **Live Mutating Auth Endpoints Pending Manual Test:** Migration `003_workstream2_auth.sql` is applied on live `mediqueue` (`staff_users.token_version = 1`) and read-only checks passed on port `5000`, while live state-mutating auth endpoints (`POST /api/auth/login`, `logout`, `logout-all`, `change-password`, `PATCH /api/staff/:id/password`, `POST /api/staff/:id/revoke-tokens`, `PATCH /api/staff/:id/status`) have not yet been manually exercised against live `mediqueue` (covered in isolated DB integration tests via `workstream2.db.test.js`).
- **Workstream 2 Session Behavior:** `POST /api/auth/logout` revokes all active sessions for the staff account via `token_version` (consistent with `POST /api/auth/logout-all`). Legacy pre-003 JWTs without `tv` return `401`, requiring staff re-login.
- **Pending Workstream 3 & Socket.IO Stabilization:** Multi-doctor `call-next` queue isolation (`doctor_profiles`, `assignment_mode`, `resolveDoctorAccount`) belongs to Workstream 3 (next), and Socket.IO `queue:unsubscribe` / branch room scoping belongs to a later stabilization workstream.
- **Timezone Cutover Window:** `002_stabilization.sql` initialized Branch `1` (`MAIN`) as `'UTC'` before it was switched to `'Asia/Kolkata'`. Any future branch timezone change must also occur outside the `00:00 UTC .. local midnight` overlap window.
- **Chrome Remote Debugging Disabled (`DevToolsActivePort` missing):** Automated `browser` subagent verification could not connect to Chrome (`ENOENT` on `C:\Users\visha\AppData\Local\Google\Chrome\User Data\DevToolsActivePort`).
- **Standing Security Guardrails to Enforce During Implementation:**
  - Ensure public Socket.IO events never emit patient phone numbers or PII (`sanitizePublicToken` allowlist).
  - Ensure all token generation and queue state changes run inside MySQL transactions (`withTransaction`).
  - Ensure staff endpoints enforce JWT + RBAC (`authenticate`, `authorize`) on the backend.
