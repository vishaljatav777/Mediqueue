# Implementation Roadmap — MediQueue Production Readiness

**Principle:** Incremental, backwards-compatible SQL migrations and modular backend/frontend additions that preserve all existing working APIs and tests at every phase.

---

## Phase 1: Foundations — Branches, Timezone, Auth Hardening & Patient Identity
**Goal:** Establish multi-branch-safe schema foundations, hospital-local `queue_date`, mid-session JWT revocation, and persistent `patients` records.
- **Database (`002_branches_and_patients.sql`):**
  - Create `branches` (seed primary branch `id = 1`, `timezone` configurable) and `patients` (with MRN generator/sequence).
  - Add `branch_id` to `departments`, `staff_users`, `tokens`, `audit_logs`; backfill `patients` from existing `tokens` rows and link `tokens.patient_id`.
  - Add `staff_users.token_version`.
- **Backend:**
  - Replace `formatUtcDate()` with branch-timezone date helper.
  - Update `authenticate` to verify `is_active` and `token_version`; add `PATCH /api/staff/:id` and `POST /api/auth/change-password`.
  - Add `patient.service.js` + `/api/patients` (`search`, `create`, `get`, `update`) and link `issueToken` to `patient_id`.
- **Frontend:**
  - Patient lookup/create workflow inside Receptionist token issuance; admin staff edit/password reset controls.
- **Verification:**
  - Migration idempotency test on populated MySQL; auth revocation unit/route tests; patient deduplication & family-shared-phone tests.

---

## Phase 2: Doctor Profiles, Schedules, Availability & Hybrid Assignment
**Goal:** Enable single/multi-doctor department routing, doctor availability toggles, hybrid assignment, and mandatory receptionist reassignment on doctor unavailability.
- **Database (`003_doctors_and_assignment.sql`):**
  - Create `doctor_profiles`, `doctor_schedules`, and `token_reassignments`.
  - Add `departments.assignment_mode`, `allow_online_booking`; add `preferred_doctor_id`, `assignment_source`, `reassignment_required`, `reassignment_reason`, `skip_count`, and `'no_show'` status to `tokens`.
- **Backend:**
  - Add `doctor.service.js` + `/api/doctors` (department doctor directory, profile/schedule CRUD, availability toggle).
  - Implement hybrid assignment inside `issueToken` transaction (preferred -> auto least-loaded available -> manual override).
  - Scope `callNextToken` to `assigned_doctor_id` for multi-doctor departments.
  - Implement unavailability flagging (`reassignment_required = 1`, zero silent moves) + `PATCH /api/tokens/:id/reassign` + authenticated `/staff` Socket.IO namespace for `staff:reassignment_required` alerts.
- **Frontend:**
  - Doctor availability bar & "My Assigned Queue" view in Doctor Console.
  - Preferred doctor selector on issuance; Receptionist Reassignment Alert banner + manual doctor assignment modal/dropdown.
- **Verification:**
  - Unit & live MySQL concurrency tests verifying: auto-assign load balancing, multi-doctor `call-next` isolation, and zero silent reassignment when a doctor becomes unavailable.

---

## Phase 3: Online Token Booking, Appointments & Check-In Workflows
**Goal:** Support online walk-in/patient token booking and scheduled appointment booking + arrival check-in.
- **Database (`004_appointments.sql`):**
  - Create `appointments` table; add `tokens.appointment_id` and `tokens.source`.
- **Backend:**
  - Add `POST /api/public/tokens` with rate limiting, online daily cap check, and duplicate-active-token prevention.
  - Add `appointment.service.js` + `/api/appointments` (`slots`, `book`, `list`, `cancel`, `no_show`, transactional `POST /api/appointments/:id/check-in`).
- **Frontend:**
  - Patient Online Booking & Appointment Slot Picker page (`/book`).
  - Receptionist "Appointments & Check-In" panel on Staff Console.
- **Verification:**
  - Transactional slot double-booking test, online duplicate-token test, check-in -> token issuance atomicity test.

---

## Phase 4: Clinical Visit Lifecycle (`visits`) & Operational Polish
**Goal:** Track full consultation encounters cleanly separated from queue tokens.
- **Database (`005_visits.sql`):**
  - Create `visits` table (`token_id` UNIQUE FK, `patient_id`, `doctor_id`, `appointment_id`, `chief_complaint`, `vitals`, `clinical_notes`, `diagnosis_summary`, `follow_up_date`).
- **Backend:**
  - Auto-create `visits` row inside `updateTokenStatus` transaction when token enters `in_consultation`; complete visit atomically on `completed`.
  - Add `GET/PATCH /api/visits/:id` and `GET /api/patients/:id/visits` (`doctor`, `admin` RBAC; PHI strictly excluded from Socket.IO and `audit_logs.metadata`).
- **Frontend:**
  - Doctor Consultation Workspace (chief complaint, vitals, clinical notes, diagnosis, follow-up date, prior visit history, Complete Visit button).
  - Audit log pagination/filtering + printable token slip.
- **Verification:**
  - RBAC tests verifying `receptionist` cannot read/write clinical `clinical_notes`/`diagnosis_summary` unless permitted, and Socket.IO PII/PHI isolation checks.

---

## Phase 5: Real-MySQL Integration Suite, Playwright E2E & Production Hardening
**Goal:** Establish CI-grade verification and production deployment readiness.
- **Testing:**
  - Real-MySQL integration test suite (`TEST_DB_NAME=mediqueue_test`) covering concurrent transactions and rollbacks.
  - Playwright headless Chromium E2E suite (desktop + mobile) covering public board, online booking, appointment check-in, receptionist reassignment, and doctor consultation.
- **Operations:**
  - `app.set('trust proxy', ...)` config, graceful health/readiness probes, backup/retention policy for `audit_logs` & `visits`, and Nginx/Caddy TLS + WebSocket proxy configuration.
