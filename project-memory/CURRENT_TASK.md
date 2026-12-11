# Current Task

## Current Development Objective
Complete frontend functional verification against backend API contracts, fix identified UI/workflow issues, and add automated frontend integration tests.

## Files Currently Being Modified
- `client/src/App.jsx`, `client/src/pages/PublicQueuePage.jsx`, `client/src/pages/StaffDashboardPage.jsx`
- `client/package.json`, `client/vite.config.js`, `client/tests/*`, `package.json`
- `project-memory/*.md`

## Current Implementation State
- Fixed missing `Re-queue` (`skipped -> waiting`) and `Call` (`skipped -> called`) actions, added `Skip / No-Show` labeling, status filter, `Call Next` department selection guard, loading/busy states, persistent Socket.IO listener on `PublicQueuePage` (no reconnect churn on filter changes), explicit API error alerts, and mobile-responsive header/form sizing.
- Added Vitest + React Testing Library suite (`PublicQueuePage.test.jsx`, `StaffWorkflow.test.jsx`) — 3/3 passing; `vite build` passing; 24/24 backend tests passing.

## Immediate Blockers
- Chrome browser automation (`chrome_devtools`) cannot attach (`DevToolsActivePort` missing locally); verified via Vitest + RTL integration tests and live server HTTP checks instead.

## Next Action
Prepare production deployment configuration (`NODE_ENV=production`, reverse proxy/TLS, DB backups) or add optional clinic enhancements (audit log pagination / printable token slip).
