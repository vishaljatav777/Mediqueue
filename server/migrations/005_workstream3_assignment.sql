-- Workstream 3 (Milestone 3B): Hybrid Doctor Assignment & Reassignment Ledger
-- Safe for re-execution after partial failure via INFORMATION_SCHEMA guards.
-- Preserves all existing records, historical token numbers/dates, and doctor assignments.
-- Uses retention-safe ON DELETE RESTRICT foreign keys (no cascade deletions) and composite branch/dept constraints.

-- 1. Supporting composite unique keys for branch/department FK integrity on token_reassignments
SELECT COUNT(*) INTO @idx_exists
  FROM INFORMATION_SCHEMA.STATISTICS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'staff_users' AND INDEX_NAME = 'uq_staff_users_id_branch';
SET @ddl = IF(@idx_exists = 0,
  'ALTER TABLE staff_users ADD UNIQUE KEY uq_staff_users_id_branch (id, branch_id)',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SELECT COUNT(*) INTO @idx_exists
  FROM INFORMATION_SCHEMA.STATISTICS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tokens' AND INDEX_NAME = 'uq_tokens_id_dept_branch';
SET @ddl = IF(@idx_exists = 0,
  'ALTER TABLE tokens ADD UNIQUE KEY uq_tokens_id_dept_branch (id, department_id, branch_id)',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 2. tokens.preferred_doctor_id & tokens.assignment_source
SELECT COUNT(*) INTO @pref_col_exists
  FROM INFORMATION_SCHEMA.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tokens' AND COLUMN_NAME = 'preferred_doctor_id';
SET @ddl = IF(@pref_col_exists = 0,
  'ALTER TABLE tokens ADD COLUMN preferred_doctor_id BIGINT UNSIGNED NULL AFTER assigned_doctor_id',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SELECT COUNT(*) INTO @src_col_exists
  FROM INFORMATION_SCHEMA.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tokens' AND COLUMN_NAME = 'assignment_source';
SET @ddl = IF(@src_col_exists = 0,
  "ALTER TABLE tokens ADD COLUMN assignment_source ENUM('preferred', 'auto', 'manual', 'unassigned') NOT NULL DEFAULT 'unassigned' AFTER preferred_doctor_id",
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Backfill assignment_source ONLY on first addition of the column so subsequent runs never alter live tokens
SET @ddl = IF(@src_col_exists = 0,
  "UPDATE tokens SET assignment_source = 'manual' WHERE assigned_doctor_id IS NOT NULL AND assignment_source = 'unassigned'",
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 3. Index & composite FK for tokens.preferred_doctor_id -> doctor_profiles(id, department_id, branch_id)
SELECT COUNT(*) INTO @idx_exists
  FROM INFORMATION_SCHEMA.STATISTICS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tokens' AND INDEX_NAME = 'idx_tokens_pref_doc_dept_branch';
SET @ddl = IF(@idx_exists = 0,
  'ALTER TABLE tokens ADD INDEX idx_tokens_pref_doc_dept_branch (preferred_doctor_id, department_id, branch_id)',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SELECT COUNT(*) INTO @fk_exists
  FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME = 'tokens'
   AND CONSTRAINT_NAME = 'fk_tokens_preferred_doc_dept_branch';
SET @ddl = IF(@fk_exists = 0,
  'ALTER TABLE tokens ADD CONSTRAINT fk_tokens_preferred_doc_dept_branch FOREIGN KEY (preferred_doctor_id, department_id, branch_id) REFERENCES doctor_profiles (id, department_id, branch_id) ON DELETE RESTRICT ON UPDATE CASCADE',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 4. Immutable reassignment ledger (retention-safe ON DELETE RESTRICT everywhere; doctor IDs -> doctor_profiles.id)
CREATE TABLE IF NOT EXISTS token_reassignments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  branch_id BIGINT UNSIGNED NOT NULL,
  token_id BIGINT UNSIGNED NOT NULL,
  department_id BIGINT UNSIGNED NOT NULL,
  from_doctor_id BIGINT UNSIGNED NULL,
  to_doctor_id BIGINT UNSIGNED NOT NULL,
  reassigned_by BIGINT UNSIGNED NOT NULL,
  reason VARCHAR(255) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_token_reassignments_token (token_id, created_at),
  KEY idx_token_reassignments_branch_time (branch_id, created_at),
  KEY idx_token_reassignments_docs (branch_id, department_id, to_doctor_id, created_at),
  CONSTRAINT fk_token_reassignments_branch
    FOREIGN KEY (branch_id) REFERENCES branches (id)
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT fk_token_reassignments_token_dept_branch
    FOREIGN KEY (token_id, department_id, branch_id) REFERENCES tokens (id, department_id, branch_id)
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT fk_token_reassignments_from_doc_dept_branch
    FOREIGN KEY (from_doctor_id, department_id, branch_id) REFERENCES doctor_profiles (id, department_id, branch_id)
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT fk_token_reassignments_to_doc_dept_branch
    FOREIGN KEY (to_doctor_id, department_id, branch_id) REFERENCES doctor_profiles (id, department_id, branch_id)
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT fk_token_reassignments_actor_branch
    FOREIGN KEY (reassigned_by, branch_id) REFERENCES staff_users (id, branch_id)
    ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
