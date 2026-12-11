-- Workstream 2: JWT Token Revocation and Staff Session Security
-- Safe for re-execution after partial failure via INFORMATION_SCHEMA guards.
-- Non-destructive: preserves all existing users, passwords, branches, departments, tokens, and audit logs.

SELECT COUNT(*) INTO @col_exists
  FROM INFORMATION_SCHEMA.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'staff_users' AND COLUMN_NAME = 'token_version';
SET @ddl = IF(@col_exists = 0,
  'ALTER TABLE staff_users ADD COLUMN token_version INT UNSIGNED NOT NULL DEFAULT 1 AFTER is_active',
  'SELECT 1');
PREPARE stmt FROM @ddl; EXECUTE stmt; DEALLOCATE PREPARE stmt;
