-- Workstream 1: Branch Foundation and Hospital-Local Queue Dates
-- Safe for re-execution after partial failure via INFORMATION_SCHEMA guards.
-- Non-destructive: preserves all existing records in default Branch 1 (MAIN).

CREATE TABLE IF NOT EXISTS branches (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  code VARCHAR(16) NOT NULL,
  name VARCHAR(150) NOT NULL,
  timezone VARCHAR(64) NOT NULL DEFAULT 'UTC',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_branches_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO branches (id, code, name, timezone, is_active)
VALUES (1, 'MAIN', 'Main Hospital', 'UTC', 1);

-- 1. departments.branch_id
SELECT COUNT(*) INTO @col_exists
  FROM INFORMATION_SCHEMA.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'departments' AND COLUMN_NAME = 'branch_id';
SET @ddl = IF(@col_exists = 0,
  'ALTER TABLE departments ADD COLUMN branch_id BIGINT UNSIGNED NULL AFTER id',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

UPDATE departments SET branch_id = 1 WHERE branch_id IS NULL;

SELECT IS_NULLABLE INTO @col_nullable
  FROM INFORMATION_SCHEMA.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'departments' AND COLUMN_NAME = 'branch_id';
SET @ddl = IF(@col_nullable = 'YES',
  'ALTER TABLE departments MODIFY COLUMN branch_id BIGINT UNSIGNED NOT NULL',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 2. staff_users.branch_id
SELECT COUNT(*) INTO @col_exists
  FROM INFORMATION_SCHEMA.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'staff_users' AND COLUMN_NAME = 'branch_id';
SET @ddl = IF(@col_exists = 0,
  'ALTER TABLE staff_users ADD COLUMN branch_id BIGINT UNSIGNED NULL AFTER id',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

UPDATE staff_users SET branch_id = 1 WHERE branch_id IS NULL;

SELECT IS_NULLABLE INTO @col_nullable
  FROM INFORMATION_SCHEMA.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'staff_users' AND COLUMN_NAME = 'branch_id';
SET @ddl = IF(@col_nullable = 'YES',
  'ALTER TABLE staff_users MODIFY COLUMN branch_id BIGINT UNSIGNED NOT NULL',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 3. queue_counters.branch_id
SELECT COUNT(*) INTO @col_exists
  FROM INFORMATION_SCHEMA.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'queue_counters' AND COLUMN_NAME = 'branch_id';
SET @ddl = IF(@col_exists = 0,
  'ALTER TABLE queue_counters ADD COLUMN branch_id BIGINT UNSIGNED NULL FIRST',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

UPDATE queue_counters qc
 INNER JOIN departments d ON d.id = qc.department_id
   SET qc.branch_id = d.branch_id
 WHERE qc.branch_id IS NULL;
UPDATE queue_counters SET branch_id = 1 WHERE branch_id IS NULL;

SELECT IS_NULLABLE INTO @col_nullable
  FROM INFORMATION_SCHEMA.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'queue_counters' AND COLUMN_NAME = 'branch_id';
SET @ddl = IF(@col_nullable = 'YES',
  'ALTER TABLE queue_counters MODIFY COLUMN branch_id BIGINT UNSIGNED NOT NULL',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 4. tokens.branch_id
SELECT COUNT(*) INTO @col_exists
  FROM INFORMATION_SCHEMA.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tokens' AND COLUMN_NAME = 'branch_id';
SET @ddl = IF(@col_exists = 0,
  'ALTER TABLE tokens ADD COLUMN branch_id BIGINT UNSIGNED NULL AFTER id',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

UPDATE tokens t
 INNER JOIN departments d ON d.id = t.department_id
   SET t.branch_id = d.branch_id
 WHERE t.branch_id IS NULL;
UPDATE tokens SET branch_id = 1 WHERE branch_id IS NULL;

SELECT IS_NULLABLE INTO @col_nullable
  FROM INFORMATION_SCHEMA.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tokens' AND COLUMN_NAME = 'branch_id';
SET @ddl = IF(@col_nullable = 'YES',
  'ALTER TABLE tokens MODIFY COLUMN branch_id BIGINT UNSIGNED NOT NULL',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 5. audit_logs.branch_id
SELECT COUNT(*) INTO @col_exists
  FROM INFORMATION_SCHEMA.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'audit_logs' AND COLUMN_NAME = 'branch_id';
SET @ddl = IF(@col_exists = 0,
  'ALTER TABLE audit_logs ADD COLUMN branch_id BIGINT UNSIGNED NULL AFTER id',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

UPDATE audit_logs SET branch_id = 1 WHERE branch_id IS NULL;

-- 6. Branch-scoped unique constraints & indexes
SELECT COUNT(*) INTO @idx_exists
  FROM INFORMATION_SCHEMA.STATISTICS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'departments' AND INDEX_NAME = 'uq_departments_id_branch';
SET @ddl = IF(@idx_exists = 0,
  'ALTER TABLE departments ADD UNIQUE KEY uq_departments_id_branch (id, branch_id)',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SELECT COUNT(*) INTO @idx_exists
  FROM INFORMATION_SCHEMA.STATISTICS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'departments' AND INDEX_NAME = 'uq_departments_branch_code';
SET @ddl = IF(@idx_exists = 0,
  'ALTER TABLE departments ADD UNIQUE KEY uq_departments_branch_code (branch_id, code)',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SELECT COUNT(*) INTO @idx_exists
  FROM INFORMATION_SCHEMA.STATISTICS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'departments' AND INDEX_NAME = 'uq_departments_code';
SET @ddl = IF(@idx_exists > 0,
  'ALTER TABLE departments DROP INDEX uq_departments_code',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SELECT COUNT(*) INTO @idx_exists
  FROM INFORMATION_SCHEMA.STATISTICS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'staff_users' AND INDEX_NAME = 'idx_staff_users_branch_role';
SET @ddl = IF(@idx_exists = 0,
  'ALTER TABLE staff_users ADD INDEX idx_staff_users_branch_role (branch_id, role, is_active)',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SELECT COUNT(*) INTO @idx_exists
  FROM INFORMATION_SCHEMA.STATISTICS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'queue_counters' AND INDEX_NAME = 'idx_queue_counters_branch_date';
SET @ddl = IF(@idx_exists = 0,
  'ALTER TABLE queue_counters ADD INDEX idx_queue_counters_branch_date (branch_id, queue_date)',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SELECT COUNT(*) INTO @idx_exists
  FROM INFORMATION_SCHEMA.STATISTICS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tokens' AND INDEX_NAME = 'uq_tokens_branch_date_number';
SET @ddl = IF(@idx_exists = 0,
  'ALTER TABLE tokens ADD UNIQUE KEY uq_tokens_branch_date_number (branch_id, queue_date, token_number)',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SELECT COUNT(*) INTO @idx_exists
  FROM INFORMATION_SCHEMA.STATISTICS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tokens' AND INDEX_NAME = 'uq_tokens_date_number';
SET @ddl = IF(@idx_exists > 0,
  'ALTER TABLE tokens DROP INDEX uq_tokens_date_number',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SELECT COUNT(*) INTO @idx_exists
  FROM INFORMATION_SCHEMA.STATISTICS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tokens' AND INDEX_NAME = 'idx_tokens_branch_date_status';
SET @ddl = IF(@idx_exists = 0,
  'ALTER TABLE tokens ADD INDEX idx_tokens_branch_date_status (branch_id, queue_date, status)',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SELECT COUNT(*) INTO @idx_exists
  FROM INFORMATION_SCHEMA.STATISTICS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'audit_logs' AND INDEX_NAME = 'idx_audit_logs_branch_time';
SET @ddl = IF(@idx_exists = 0,
  'ALTER TABLE audit_logs ADD INDEX idx_audit_logs_branch_time (branch_id, created_at)',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 7. Foreign keys & composite branch constraints
SELECT COUNT(*) INTO @fk_exists
  FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'departments' AND CONSTRAINT_NAME = 'fk_departments_branch';
SET @ddl = IF(@fk_exists = 0,
  'ALTER TABLE departments ADD CONSTRAINT fk_departments_branch FOREIGN KEY (branch_id) REFERENCES branches (id) ON DELETE RESTRICT ON UPDATE CASCADE',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SELECT COUNT(*) INTO @fk_exists
  FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'staff_users' AND CONSTRAINT_NAME = 'fk_staff_users_branch';
SET @ddl = IF(@fk_exists = 0,
  'ALTER TABLE staff_users ADD CONSTRAINT fk_staff_users_branch FOREIGN KEY (branch_id) REFERENCES branches (id) ON DELETE RESTRICT ON UPDATE CASCADE',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SELECT COUNT(*) INTO @fk_exists
  FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'queue_counters' AND CONSTRAINT_NAME = 'fk_queue_counters_branch';
SET @ddl = IF(@fk_exists = 0,
  'ALTER TABLE queue_counters ADD CONSTRAINT fk_queue_counters_branch FOREIGN KEY (branch_id) REFERENCES branches (id) ON DELETE RESTRICT ON UPDATE CASCADE',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SELECT COUNT(*) INTO @fk_exists
  FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'queue_counters' AND CONSTRAINT_NAME = 'fk_queue_counters_dept_branch';
SET @ddl = IF(@fk_exists = 0,
  'ALTER TABLE queue_counters ADD CONSTRAINT fk_queue_counters_dept_branch FOREIGN KEY (department_id, branch_id) REFERENCES departments (id, branch_id) ON DELETE CASCADE ON UPDATE CASCADE',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SELECT COUNT(*) INTO @fk_exists
  FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tokens' AND CONSTRAINT_NAME = 'fk_tokens_branch';
SET @ddl = IF(@fk_exists = 0,
  'ALTER TABLE tokens ADD CONSTRAINT fk_tokens_branch FOREIGN KEY (branch_id) REFERENCES branches (id) ON DELETE RESTRICT ON UPDATE CASCADE',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SELECT COUNT(*) INTO @fk_exists
  FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tokens' AND CONSTRAINT_NAME = 'fk_tokens_dept_branch';
SET @ddl = IF(@fk_exists = 0,
  'ALTER TABLE tokens ADD CONSTRAINT fk_tokens_dept_branch FOREIGN KEY (department_id, branch_id) REFERENCES departments (id, branch_id) ON DELETE RESTRICT ON UPDATE CASCADE',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SELECT COUNT(*) INTO @fk_exists
  FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'audit_logs' AND CONSTRAINT_NAME = 'fk_audit_logs_branch';
SET @ddl = IF(@fk_exists = 0,
  'ALTER TABLE audit_logs ADD CONSTRAINT fk_audit_logs_branch FOREIGN KEY (branch_id) REFERENCES branches (id) ON DELETE SET NULL ON UPDATE CASCADE',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;
