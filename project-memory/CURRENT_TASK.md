# Current Task

## Current Development Objective
Workstream 3 — Milestone 3A (Doctor Foundation): `doctor_profiles`, canonical `doctor_profiles.id` resolution (`resolveDoctorAccount`), `departments.assignment_mode`, doctor staff lifecycle sync, explicit doctor availability & non-silent unavailability flagging, and partial-safe migration `004_workstream3_doctors.sql`.

## Files Currently Being Modified
- `server/migrations/004_workstream3_doctors.sql`
- `server/src/app.js`
- `server/src/services/doctor.service.js`, `server/src/controllers/doctor.controller.js`, `server/src/routes/doctor.routes.js`, `server/src/validators/doctor.validator.js`
- `server/src/services/department.service.js`, `department.controller.js`, `department.routes.js`, `department.validator.js`
- `server/src/services/auth.service.js`, `auth.controller.js`, `auth.validator.js`
- `server/src/services/token.service.js`
- `server/tests/doctor.service.test.js`, `token.service.test.js`, `integration/workstream1.db.test.js`, `integration/workstream2.db.test.js`, `integration/workstream3_m3a.db.test.js`
- `project-memory/*.md`

## Current Implementation State
- Milestone 3A implemented and verified (`39/39` unit/route tests and `8/8` isolated real-MySQL integration tests passing); auto-assignment, `call-next` isolation, reassignment APIs (`Milestone 3B`), and frontend changes (`Milestone 3C`) intentionally excluded.
- **Live DB Status:** Local `mediqueue` remains untouched at migration `003` (`004_workstream3_doctors.sql` NOT executed yet; awaiting explicit review & approval).

## Immediate Blockers
- None (awaiting review and approval to back up `mediqueue` and apply `004_workstream3_doctors.sql` before starting Milestone 3B).

## Next Action
Review Milestone 3A implementation, back up local `mediqueue`, apply `004_workstream3_doctors.sql` (`npm --prefix server run migrate`), and then proceed to **Milestone 3B** (preferred/auto/manual token assignment, `call-next` isolation, and `PATCH /api/tokens/:id/reassign`).
