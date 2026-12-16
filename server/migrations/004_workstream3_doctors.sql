-- Workstream 3 (Milestone 3A): Doctor Foundation & Assignment Mode
-- Safe for re-execution after partial interruption via INFORMATION_SCHEMA guards
-- and an explicit transactional per-token remap checkpoint table (_migration_004_doctor_remap).
-- Preserves all existing staff accounts, departments, tokens, queue numbers, and audit logs.
-- Uses doctor_profiles.id as the canonical doctor identifier and preserves profiles on staff changes.

-- 1. departments.assignment_mode (single_doctor default preserves backward compatibility)
SELECT COUNT(*) INTO @col_exists
  FROM INFORMATION_SCHEMA.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'departments' AND COLUMN_NAME = 'assignment_mode';
SET @ddl = IF(@col_exists = 0,
  "ALTER TABLE departments ADD COLUMN assignment_mode ENUM('single_doctor', 'multi_doctor') NOT NULL DEFAULT 'single_doctor' AFTER name",
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 2. doctor_profiles table (id != staff_users.id; ON DELETE RESTRICT preserves historical references)
CREATE TABLE IF NOT EXISTS doctor_profiles (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  staff_user_id BIGINT UNSIGNED NOT NULL,
  branch_id BIGINT UNSIGNED NOT NULL,
  department_id BIGINT UNSIGNED NULL,
  specialization VARCHAR(120) NULL,
  qualification VARCHAR(120) NULL,
  room_number VARCHAR(32) NULL,
  availability_status ENUM('available', 'busy', 'on_break', 'off_duty', 'unavailable') NOT NULL DEFAULT 'off_duty',
  availability_reason VARCHAR(255) NULL,
  availability_updated_at TIMESTAMP NULL DEFAULT NULL,
  is_accepting_walk_ins TINYINT(1) NOT NULL DEFAULT 1,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_doctor_profiles_staff (staff_user_id),
  UNIQUE KEY uq_doctor_profiles_id_branch (id, branch_id),
  UNIQUE KEY uq_doctor_profiles_id_dept_branch (id, department_id, branch_id),
  KEY idx_doctor_profiles_dept_avail (branch_id, department_id, is_active, availability_status, is_accepting_walk_ins),
  CONSTRAINT fk_doctor_profiles_staff
    FOREIGN KEY (staff_user_id) REFERENCES staff_users (id)
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT fk_doctor_profiles_branch
    FOREIGN KEY (branch_id) REFERENCES branches (id)
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT fk_doctor_profiles_dept_branch
    FOREIGN KEY (department_id, branch_id) REFERENCES departments (id, branch_id)
    ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Backfill doctor_profiles for existing doctor staff accounts (idempotent via UNIQUE staff_user_id)
INSERT IGNORE INTO doctor_profiles (
  staff_user_id,
  branch_id,
  department_id,
  availability_status,
  is_accepting_walk_ins,
  is_active
)
SELECT u.id,
       u.branch_id,
       COALESCE(
         u.department_id,
         (
           SELECT t.department_id
             FROM tokens t
            WHERE t.assigned_doctor_id = u.id
              AND t.branch_id = u.branch_id
            ORDER BY t.id DESC
            LIMIT 1
         )
       ),
       'off_duty',
       1,
       u.is_active
  FROM staff_users u
 WHERE u.role = 'doctor';

-- 4. tokens.reassignment_required & tokens.reassignment_reason
SELECT COUNT(*) INTO @col_exists
  FROM INFORMATION_SCHEMA.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tokens' AND COLUMN_NAME = 'reassignment_required';
SET @ddl = IF(@col_exists = 0,
  'ALTER TABLE tokens ADD COLUMN reassignment_required TINYINT(1) NOT NULL DEFAULT 0 AFTER assigned_doctor_id',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SELECT COUNT(*) INTO @col_exists
  FROM INFORMATION_SCHEMA.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tokens' AND COLUMN_NAME = 'reassignment_reason';
SET @ddl = IF(@col_exists = 0,
  'ALTER TABLE tokens ADD COLUMN reassignment_reason VARCHAR(255) NULL AFTER reassignment_required',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 5. Recoverable, atomic legacy tokens.assigned_doctor_id conversion (staff_users.id -> doctor_profiles.id)
-- State detection does NOT trust absence of fk_tokens_assigned_doctor alone:
--   - _migration_004_doctor_remap captures exact per-token legacy_staff_user_id -> target_doctor_profile_id
--     BEFORE fk_tokens_assigned_doctor is dropped.
--   - Dropping fk_tokens_assigned_doctor later cannot trigger duplicate/corrupt remapping on resume
--     because START TRANSACTION atomically converts tokens and flips converted = 1 together.
--   - The checkpoint table is dropped ONLY after fk_tokens_assigned_doc_dept_branch is verified in place.
SELECT COUNT(*) INTO @new_fk_exists
  FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME = 'tokens'
   AND CONSTRAINT_NAME = 'fk_tokens_assigned_doc_dept_branch';

SELECT COUNT(*) INTO @old_fk_exists
  FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME = 'tokens'
   AND CONSTRAINT_NAME = 'fk_tokens_assigned_doctor'
   AND REFERENCED_TABLE_NAME = 'staff_users';

CREATE TABLE IF NOT EXISTS _migration_004_doctor_remap (
  token_id BIGINT UNSIGNED NOT NULL,
  legacy_staff_user_id BIGINT UNSIGNED NOT NULL,
  target_doctor_profile_id BIGINT UNSIGNED NOT NULL,
  converted TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (token_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5a. Snapshot legacy token -> doctor_profile mapping strictly before dropping legacy FK (never overwrites converted=1)
SET @ddl = IF(@new_fk_exists = 0 AND @old_fk_exists > 0,
  'INSERT IGNORE INTO _migration_004_doctor_remap (token_id, legacy_staff_user_id, target_doctor_profile_id, converted)
   SELECT t.id, t.assigned_doctor_id, dp.id, 0
     FROM tokens t
    INNER JOIN doctor_profiles dp
       ON dp.staff_user_id = t.assigned_doctor_id
      AND dp.branch_id = t.branch_id
      AND dp.department_id = t.department_id
    WHERE t.assigned_doctor_id IS NOT NULL',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 5b. Fail safely BEFORE dropping legacy FK if any non-null token reference cannot map cleanly
SELECT COUNT(*) INTO @unmappable_count
  FROM tokens t
  LEFT JOIN _migration_004_doctor_remap m ON m.token_id = t.id
 WHERE @new_fk_exists = 0
   AND @old_fk_exists > 0
   AND t.assigned_doctor_id IS NOT NULL
   AND m.token_id IS NULL;

-- Force a deterministic error cleanly without dropping fk_tokens_assigned_doctor if unmappable legacy rows exist
SET @ddl = IF(@unmappable_count > 0,
  'SIGNAL SQLSTATE ''45000'' SET MESSAGE_TEXT = ''Migration 004 aborted: unmapped tokens.assigned_doctor_id references exist''',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 5c. Drop legacy FK referencing staff_users(id) only once checkpoint is safely persisted
SET @ddl = IF(@old_fk_exists > 0,
  'ALTER TABLE tokens DROP FOREIGN KEY fk_tokens_assigned_doctor',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 5d. Transactional per-token conversion guarded by m.converted = 0 and t.assigned_doctor_id = m.legacy_staff_user_id
-- If interrupted after step 5c and before commit, m.converted remains 0 and resumes cleanly on rerun.
-- If interrupted after commit and before step 6 FK creation, m.converted is 1 and 0 rows are re-touched.
START TRANSACTION;
UPDATE tokens t
 INNER JOIN _migration_004_doctor_remap m ON m.token_id = t.id
   SET t.assigned_doctor_id = m.target_doctor_profile_id
 WHERE m.converted = 0
   AND t.assigned_doctor_id = m.legacy_staff_user_id;
UPDATE _migration_004_doctor_remap
   SET converted = 1
 WHERE converted = 0;
COMMIT;

-- 6. Supporting indexes & composite branch/department FK for tokens.assigned_doctor_id -> doctor_profiles
SELECT COUNT(*) INTO @idx_exists
  FROM INFORMATION_SCHEMA.STATISTICS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tokens' AND INDEX_NAME = 'idx_tokens_doc_dept_branch';
SET @ddl = IF(@idx_exists = 0,
  'ALTER TABLE tokens ADD INDEX idx_tokens_doc_dept_branch (assigned_doctor_id, department_id, branch_id)',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SELECT COUNT(*) INTO @idx_exists
  FROM INFORMATION_SCHEMA.STATISTICS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tokens' AND INDEX_NAME = 'idx_tokens_dept_doc_queue';
SET @ddl = IF(@idx_exists = 0,
  'ALTER TABLE tokens ADD INDEX idx_tokens_dept_doc_queue (branch_id, department_id, queue_date, assigned_doctor_id, status, priority, sequence_number)',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SELECT COUNT(*) INTO @idx_exists
  FROM INFORMATION_SCHEMA.STATISTICS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tokens' AND INDEX_NAME = 'idx_tokens_reassignment';
SET @ddl = IF(@idx_exists = 0,
  'ALTER TABLE tokens ADD INDEX idx_tokens_reassignment (branch_id, queue_date, reassignment_required, status)',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SELECT COUNT(*) INTO @fk_exists
  FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME = 'tokens'
   AND CONSTRAINT_NAME = 'fk_tokens_assigned_doc_dept_branch';
SET @ddl = IF(@fk_exists = 0,
  'ALTER TABLE tokens ADD CONSTRAINT fk_tokens_assigned_doc_dept_branch FOREIGN KEY (assigned_doctor_id, department_id, branch_id) REFERENCES doctor_profiles (id, department_id, branch_id) ON DELETE RESTRICT ON UPDATE CASCADE',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 7. Remove checkpoint table ONLY after composite doctor_profiles FK exists and 0 unconverted rows remain
SELECT COUNT(*) INTO @final_fk_exists
  FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME = 'tokens'
   AND CONSTRAINT_NAME = 'fk_tokens_assigned_doc_dept_branch';

SELECT COUNT(*) INTO @pending_remaps
  FROM _migration_004_doctor_remap
 WHERE converted = 0;

SET @ddl = IF(@final_fk_exists > 0 AND @pending_remaps = 0,
  'DROP TABLE IF EXISTS _migration_004_doctor_remap',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;
