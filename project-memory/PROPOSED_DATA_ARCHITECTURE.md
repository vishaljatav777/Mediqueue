# Proposed Data Architecture — MediQueue (MySQL 8.0)

**Purpose:** Target relational data model supporting single-hospital production launch with multi-branch readiness, single/multi-doctor departments, patient identity, hybrid doctor assignment, explicit unavailability reassignment, appointments, check-ins, and clinical visits.

---

## Core Design Principles
1. **Multi-Branch Ready from Day 1:** Every operational entity carries `branch_id` (defaulting to primary branch `id = 1` initially) so adding hospital branches requires zero schema rewrites.
2. **Timezone-Safe Daily Queues:** `branches.timezone` (IANA string, e.g., `'Asia/Kolkata'`) drives `queue_date` computation rather than UTC midnight.
3. **Separated Identity vs. Queue vs. Encounter:**
   - `patients` = persistent patient identity (MRN, demographics, phone)
   - `appointments` = scheduled future/same-day time-slot bookings
   - `tokens` = transient daily queue state & hybrid doctor assignment
   - `visits` = clinical encounter record (chief complaint, vitals, clinical notes, diagnosis, follow-up)
4. **Explicit Unavailability Guardrail:** A doctor going unavailable **never** triggers silent reassignment on `tokens.assigned_doctor_id`; instead `reassignment_required = 1` flags the token for receptionist action and records `token_reassignments` + `audit_logs`.

---

## Entity-Relationship Overview

```text
branches (1) ──< departments (N) ──< queue_counters (N)
   │                   │
   │                   ├──< staff_users (N) ──(1:1 optional)── doctor_profiles (1) ──< doctor_schedules (N)
   │                   │
   ├──< patients (N) ──┼──< appointments (N) ──(0..1)── tokens (N) ──(0..1)── visits (1)
   │                   │                                   │
   │                   └───────────────────────────────────┴──< token_reassignments (N)
   └──< audit_logs (N)
```

---

## Proposed Tables & Schema Changes

### 1. `branches` *(New)*
| Column | Type & Constraints | Notes |
| --- | --- | --- |
| `id` | `BIGINT UNSIGNED PK AUTO_INCREMENT` | Branch `1` = primary hospital |
| `code` | `VARCHAR(16) UNIQUE NOT NULL` | e.g., `MAIN` |
| `name` | `VARCHAR(150) NOT NULL` | Hospital/branch name |
| `timezone` | `VARCHAR(64) NOT NULL DEFAULT 'UTC'` | IANA timezone for `queue_date` |
| `address` | `VARCHAR(255) NULL` | Optional |
| `is_active` | `TINYINT(1) NOT NULL DEFAULT 1` | |
| `created_at`, `updated_at` | `TIMESTAMP` | |

### 2. `departments` *(Alter Existing)*
- **Add:**
  - `branch_id BIGINT UNSIGNED NOT NULL` (FK -> `branches.id`, backfill `1`)
  - `assignment_mode ENUM('single_doctor', 'multi_doctor') NOT NULL DEFAULT 'multi_doctor'`
  - `allow_online_booking TINYINT(1) NOT NULL DEFAULT 1`
  - `max_online_daily_tokens INT UNSIGNED NULL` (optional daily online cap)
- **Indexes:** Replace `uq_departments_code (code)` with `uq_departments_branch_code (branch_id, code)`.

### 3. `staff_users` *(Alter Existing)*
- **Add:**
  - `branch_id BIGINT UNSIGNED NOT NULL` (FK -> `branches.id`, backfill `1`)
  - `token_version INT UNSIGNED NOT NULL DEFAULT 1` (incremented on deactivation / password reset to invalidate active JWTs)
- **Indexes:** Add `idx_staff_users_branch_role (branch_id, role, is_active)`.

### 4. `doctor_profiles` *(New — 1:1 with `staff_users` where `role = 'doctor'`)*
| Column | Type & Constraints | Notes |
| --- | --- | --- |
| `staff_user_id` | `BIGINT UNSIGNED PK`, FK -> `staff_users.id` (`ON DELETE CASCADE`) | 1:1 with doctor user |
| `branch_id` | `BIGINT UNSIGNED NOT NULL`, FK -> `branches.id` | |
| `department_id` | `BIGINT UNSIGNED NOT NULL`, FK -> `departments.id` | Primary clinic |
| `specialization` | `VARCHAR(120) NULL` | Displayed on booking UI |
| `qualification` | `VARCHAR(120) NULL` | Optional |
| `room_number` | `VARCHAR(32) NULL` | Consultation cabin/room |
| `avg_consult_minutes` | `SMALLINT UNSIGNED NOT NULL DEFAULT 15` | Slot sizing & wait estimation |
| `availability_status` | `ENUM('available', 'busy', 'on_break', 'off_duty', 'unavailable') NOT NULL DEFAULT 'off_duty'` | Explicit availability state |
| `availability_note` | `VARCHAR(255) NULL` | Reason shown to receptionists |
| `availability_updated_at` | `TIMESTAMP NULL` | |
| `is_accepting_walk_ins` | `TINYINT(1) NOT NULL DEFAULT 1` | |
| `is_accepting_appointments` | `TINYINT(1) NOT NULL DEFAULT 1` | |
| `created_at`, `updated_at` | `TIMESTAMP` | |
- **Indexes:** `idx_doctor_profiles_dept_avail (department_id, availability_status, is_accepting_walk_ins)`.

### 5. `doctor_schedules` *(New)*
| Column | Type & Constraints | Notes |
| --- | --- | --- |
| `id` | `BIGINT UNSIGNED PK AUTO_INCREMENT` | |
| `doctor_id` | `BIGINT UNSIGNED NOT NULL`, FK -> `doctor_profiles.staff_user_id` (`ON DELETE CASCADE`) | |
| `day_of_week` | `TINYINT UNSIGNED NOT NULL` (`0..6`) | Weekly schedule |
| `start_time` | `TIME NOT NULL` | e.g., `09:00:00` |
| `end_time` | `TIME NOT NULL` | e.g., `17:00:00` |
| `slot_duration_minutes` | `SMALLINT UNSIGNED NOT NULL DEFAULT 15` | |
| `max_patients_per_slot` | `TINYINT UNSIGNED NOT NULL DEFAULT 1` | |
| `is_active` | `TINYINT(1) NOT NULL DEFAULT 1` | |
- **Constraints/Indexes:** `idx_doctor_schedules_lookup (doctor_id, day_of_week, is_active)`.

### 6. `patients` *(New)*
| Column | Type & Constraints | Notes |
| --- | --- | --- |
| `id` | `BIGINT UNSIGNED PK AUTO_INCREMENT` | |
| `branch_id` | `BIGINT UNSIGNED NOT NULL`, FK -> `branches.id` | |
| `mrn` | `VARCHAR(32) NOT NULL` | Medical Record Number (`MAIN-P000001`) |
| `full_name` | `VARCHAR(120) NOT NULL` | |
| `phone` | `VARCHAR(24) NOT NULL` | Stored here; never emitted publicly |
| `date_of_birth` | `DATE NULL` | |
| `gender` | `ENUM('male', 'female', 'other', 'prefer_not_to_say') NULL` | |
| `email` | `VARCHAR(191) NULL` | Optional |
| `is_active` | `TINYINT(1) NOT NULL DEFAULT 1` | |
| `created_at`, `updated_at` | `TIMESTAMP` | |
- **Indexes:** `uq_patients_branch_mrn (branch_id, mrn)`, `idx_patients_branch_phone (branch_id, phone)`, `idx_patients_name (full_name)`. *(Phone is indexed, not globally unique, to support family members sharing a phone number.)*

### 7. `appointments` *(New)*
| Column | Type & Constraints | Notes |
| --- | --- | --- |
| `id` | `BIGINT UNSIGNED PK AUTO_INCREMENT` | |
| `branch_id` | `BIGINT UNSIGNED NOT NULL`, FK -> `branches.id` | |
| `patient_id` | `BIGINT UNSIGNED NOT NULL`, FK -> `patients.id` | |
| `department_id` | `BIGINT UNSIGNED NOT NULL`, FK -> `departments.id` | |
| `preferred_doctor_id` | `BIGINT UNSIGNED NULL`, FK -> `staff_users.id` (`ON DELETE SET NULL`) | Optional patient preference |
| `assigned_doctor_id` | `BIGINT UNSIGNED NULL`, FK -> `staff_users.id` (`ON DELETE SET NULL`) | Assigned doctor |
| `appointment_date` | `DATE NOT NULL` | Branch local date |
| `slot_start` | `TIME NOT NULL` | |
| `slot_end` | `TIME NOT NULL` | |
| `source` | `ENUM('online', 'reception') NOT NULL DEFAULT 'online'` | |
| `status` | `ENUM('booked', 'checked_in', 'cancelled', 'no_show', 'completed') NOT NULL DEFAULT 'booked'` | |
| `reason` | `VARCHAR(300) NULL` | Visit reason |
| `created_by` | `BIGINT UNSIGNED NULL`, FK -> `staff_users.id` (`ON DELETE SET NULL`) | NULL for online |
| `checked_in_at` | `TIMESTAMP NULL` | |
| `created_at`, `updated_at` | `TIMESTAMP` | |
- **Indexes:** `idx_appointments_date_dept (branch_id, appointment_date, department_id, status)`, `idx_appointments_doctor_slot (assigned_doctor_id, appointment_date, slot_start, status)`.

### 8. `tokens` *(Alter Existing)*
- **Add:**
  - `branch_id BIGINT UNSIGNED NOT NULL` (FK -> `branches.id`, backfill `1`)
  - `patient_id BIGINT UNSIGNED NOT NULL` (FK -> `patients.id`, backfilled from existing `patient_name`/`patient_phone`)
  - `appointment_id BIGINT UNSIGNED NULL UNIQUE` (FK -> `appointments.id` `ON DELETE SET NULL`)
  - `source ENUM('walk_in', 'online', 'appointment') NOT NULL DEFAULT 'walk_in'`
  - `preferred_doctor_id BIGINT UNSIGNED NULL` (FK -> `staff_users.id` `ON DELETE SET NULL`)
  - `assignment_source ENUM('preferred', 'auto', 'manual', 'unassigned') NOT NULL DEFAULT 'unassigned'`
  - `reassignment_required TINYINT(1) NOT NULL DEFAULT 0`
  - `reassignment_reason VARCHAR(255) NULL`
  - `skip_count TINYINT UNSIGNED NOT NULL DEFAULT 0`
- **Modify `status`:** `ENUM('waiting', 'called', 'in_consultation', 'completed', 'skipped', 'no_show', 'cancelled')`.
- **Indexes:**
  - Replace `uq_tokens_date_number` with `uq_tokens_branch_date_number (branch_id, queue_date, token_number)`.
  - Add `idx_tokens_doctor_queue (assigned_doctor_id, queue_date, status, priority, sequence_number)`.
  - Add `idx_tokens_reassignment (branch_id, queue_date, reassignment_required, status)`.

### 9. `token_reassignments` *(New — Explicit Reassignment History)*
| Column | Type & Constraints | Notes |
| --- | --- | --- |
| `id` | `BIGINT UNSIGNED PK AUTO_INCREMENT` | |
| `token_id` | `BIGINT UNSIGNED NOT NULL`, FK -> `tokens.id` (`ON DELETE CASCADE`) | |
| `from_doctor_id` | `BIGINT UNSIGNED NULL`, FK -> `staff_users.id` | Previous doctor |
| `to_doctor_id` | `BIGINT UNSIGNED NOT NULL`, FK -> `staff_users.id` | New doctor |
| `reassigned_by` | `BIGINT UNSIGNED NOT NULL`, FK -> `staff_users.id` | Receptionist / Admin |
| `reason` | `VARCHAR(255) NOT NULL` | e.g., `doctor_unavailable`, `load_balance` |
| `created_at` | `TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP` | |

### 10. `visits` *(New — Clinical Encounter Lifecycle)*
| Column | Type & Constraints | Notes |
| --- | --- | --- |
| `id` | `BIGINT UNSIGNED PK AUTO_INCREMENT` | |
| `branch_id` | `BIGINT UNSIGNED NOT NULL`, FK -> `branches.id` | |
| `token_id` | `BIGINT UNSIGNED NOT NULL UNIQUE`, FK -> `tokens.id` | 1:1 with consulted token |
| `patient_id` | `BIGINT UNSIGNED NOT NULL`, FK -> `patients.id` | |
| `department_id` | `BIGINT UNSIGNED NOT NULL`, FK -> `departments.id` | |
| `doctor_id` | `BIGINT UNSIGNED NOT NULL`, FK -> `staff_users.id` | Attending doctor |
| `appointment_id` | `BIGINT UNSIGNED NULL`, FK -> `appointments.id` | |
| `chief_complaint` | `VARCHAR(500) NULL` | |
| `vitals` | `JSON NULL` | e.g., BP, temp, pulse |
| `clinical_notes` | `TEXT NULL` | Protected PHI (never emitted on Socket.IO) |
| `diagnosis_summary` | `VARCHAR(500) NULL` | Protected PHI |
| `follow_up_date` | `DATE NULL` | |
| `status` | `ENUM('in_progress', 'completed', 'cancelled') NOT NULL DEFAULT 'in_progress'` | |
| `started_at` | `TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP` | |
| `completed_at` | `TIMESTAMP NULL` | |
| `created_at`, `updated_at` | `TIMESTAMP` | |
- **Indexes:** `idx_visits_patient_history (patient_id, started_at DESC)`, `idx_visits_doctor_date (doctor_id, started_at DESC)`.

### 11. `audit_logs` *(Alter Existing)*
- **Add:** `branch_id BIGINT UNSIGNED NULL` (FK -> `branches.id`), plus index `idx_audit_logs_branch_time (branch_id, created_at DESC)`.

---

## Hybrid Doctor Assignment & Unavailability Rules
1. **Single-Doctor Department (`assignment_mode = 'single_doctor'`):** Auto-selects the department's single active doctor if available; if unavailable, flags `reassignment_required = 1` (or rejects online booking if clinic is closed).
2. **Multi-Doctor Department (`assignment_mode = 'multi_doctor'`):**
   - **Priority 1 — Patient Preference (`preferred_doctor_id`):** Validate doctor belongs to department, is active, and `availability_status IN ('available', 'busy')` -> `assigned_doctor_id = preferred_doctor_id`, `assignment_source = 'preferred'`.
   - **Priority 2 — System Auto-Assignment:** Select active doctor in department with `availability_status = 'available'` AND `is_accepting_walk_ins = 1` having the lowest active queue count (`waiting + called + in_consultation` for today) -> `assignment_source = 'auto'`.
   - **Priority 3 — Receptionist Manual Override:** Receptionist/Admin may pass `assignedDoctorId` on issuance or call `PATCH /api/tokens/:id/reassign` -> `assignment_source = 'manual'`.
3. **Doctor Unavailability Invariant:**
   - When a doctor toggles to `unavailable` or `off_duty`, `assigned_doctor_id` is **preserved** on existing `waiting`/`called` tokens and `reassignment_required` is set to `1`.
   - A doctor's `callNextToken` only pulls tokens assigned to them (or explicitly unassigned in pooled mode), never another doctor's patients.
   - Receptionist manually reassigns flagged tokens via `PATCH /api/tokens/:id/reassign`, recording `token_reassignments` + `audit_logs`.
