# Current Task

## Current Development Objective
Pre-Workstream 3 release engineering preparation: create & verify a post-003 `mediqueue` backup, reconcile `project-memory/` documentation with actual WS1/WS2 & live DB state (`003`), and confirm Git safety before starting Workstream 3.

## Files Currently Being Modified
- `project-memory/API_REFERENCE.md`
- `project-memory/ARCHITECTURE.md`
- `project-memory/CHANGELOG.md`
- `project-memory/CURRENT_TASK.md`
- `project-memory/DATABASE_SCHEMA.md`
- `project-memory/FILE_MAP.md`
- `project-memory/IMPLEMENTATION_STATUS.md`
- `project-memory/KNOWN_ISSUES.md`
- `project-memory/NEXT_STEPS.md`

## Current Implementation State
- **Workstream 1 (Branch Foundation & Hospital-Local Queue Dates):** Completed and applied (`002_stabilization.sql`, Branch `1` `MAIN` set to `Asia/Kolkata`).
- **Workstream 2 (JWT Token Revocation & Staff Session Security):** Completed and migration `003_workstream2_auth.sql` applied on live `mediqueue` (`staff_users.token_version = 1` for `id = 1`; running server on port `5000` reloaded with latest `auth.service.js`).
- **Live DB State:** Migration `003` is applied cleanly on `mediqueue`; post-003 full backup created at `C:\Project\Mediqueue\backups\mediqueue_post_003_2026-12-11_16-14-18.sql` (`16338` bytes) and validated by restoring into isolated temporary `mediqueue_backup_verify`.
- **Verification Gap:** Read-only runtime auth checks passed on port `5000`, while live mutating auth endpoints (`login`, `logout`, `logout-all`, `change-password`, `PATCH /api/staff/:id/password`, `revoke-tokens`, `PATCH /api/staff/:id/status`) have not yet been manually tested against the live DB.

## Immediate Blockers
- None (awaiting user approval to commit WS1+WS2 changes on `main` and/or begin Workstream 3).

## Next Action
Prepare and review **Workstream 3** (`doctor_profiles`, `assignment_mode`, doctor identity resolution, and multi-doctor `call-next` queue isolation), and optionally manually exercise live mutating auth endpoints and commit WS1+WS2 on `main` once approved.
