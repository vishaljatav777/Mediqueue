# Current Task

## Current Development Objective
Scaffold the MediQueue `server/` and `client/` workspaces, design the initial MySQL schema, verify baseline tests and build, and sync repository state with GitHub.

## Files Currently Being Modified
- `package.json`, `.gitignore`
- `server/**` (Express app, middleware, Socket.IO sanitizer, MySQL pool/migration, unit tests)
- `client/**` (React + Vite + Tailwind CSS v4 shell, API/Socket services, AuthContext, pages)
- `project-memory/*.md`

## Current Implementation State
- Git linked to `https://github.com/vishaljatav777/Mediqueue.git` (`main`).
- Backend foundation scaffolded; 8/8 unit tests pass (`node --test`).
- Frontend foundation scaffolded; `vite build` succeeds.
- Initial MySQL migration (`001_initial_schema.sql`) authored; awaiting local `.env` and MySQL run.

## Immediate Blockers
- None for code development. Running `npm run migrate` locally requires creating `server/.env` from `server/.env.example` with local MySQL credentials.

## Next Action
Implement Staff Authentication & RBAC (`POST /api/auth/login`, `GET /api/auth/me`, `staff_users` service, and seed/admin bootstrap) plus Department & Queue foundations.
