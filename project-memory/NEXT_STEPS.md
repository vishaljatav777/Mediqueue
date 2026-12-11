# Next Steps

1. **Git Review & Checkpoint Commit (Upon Approval):** Review `git status` / `git diff`, verify no `.env`, secrets, or `backups/` files are staged, and commit completed Workstream 1 + Workstream 2 changes on `main`.
2. **Optional Live Auth Mutation Verification:** Manually test live state-mutating auth endpoints (`POST /api/auth/login`, `logout`, `logout-all`, `change-password`, `PATCH /api/staff/:id/password`, `POST /api/staff/:id/revoke-tokens`, `PATCH /api/staff/:id/status`) against port `5000` (not yet manually tested live, though covered in `workstream2.db.test.js`).
3. **Workstream 3 (Next Development Workstream):** Implement `doctor_profiles`, canonical `resolveDoctorAccount(staffUserId)` identity mapping (`staff_users.id` vs. `doctor_profiles.id`), `departments.assignment_mode` (`single_doctor` / `multi_doctor`), authorized doctor assignment, and isolated multi-doctor `call-next` / status transitions.
4. **Workstream 4 & 5 (Remaining Stabilization):** Fix Socket.IO `queue:unsubscribe` and branch room scoping (`server/src/socket/index.js`), add concurrency/reassignment MySQL integration tests, and add Playwright E2E coverage.
5. **Production Deployment Prep:** Configure production MySQL, TLS reverse proxy (Nginx/Caddy) with WebSocket upgrade support for Socket.IO, `NODE_ENV=production`, strong `JWT_SECRET` / `CLIENT_ORIGIN`, and `HOSPITAL_TIMEZONE`.
