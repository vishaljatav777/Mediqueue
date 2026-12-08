# Current Task

## Current Development Objective
Seed initial admin user, add rate limiting on public/auth endpoints, implement the Admin Audit History API & UI, and verify live MySQL + Express integration.

## Files Currently Being Modified
- `server/src/middleware/rateLimit.js`, `server/src/services/audit.service.js`, `server/src/validators/audit.validator.js`, `server/src/controllers/audit.controller.js`, `server/src/routes/audit.routes.js`, `server/src/routes/auth.routes.js`, `server/src/routes/token.routes.js`, `server/src/app.js`, `server/tests/audit.ratelimit.test.js`
- `client/src/services/api.js`, `client/src/pages/StaffDashboardPage.jsx`
- `project-memory/*.md`

## Current Implementation State
- Initial admin user (`userId: 1`) seeded in MySQL via `npm run seed`.
- Rate limiting and `/api/audit-logs` implemented and verified (24/24 backend tests passing, `vite build` passing, live MySQL smoke check passing).

## Immediate Blockers
- None. (Note: port `5000` is currently held by another local process; adjust `PORT` in `server/.env` and `client/.env` if needed when starting dev servers.)

## Next Action
Start backend and frontend dev servers (`npm run dev:server`, `npm run dev:client`) for interactive end-to-end QA or deploy to target environment.
