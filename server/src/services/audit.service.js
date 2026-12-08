import { query as defaultQuery } from '../config/db.js';
import { redactPii } from '../utils/logger.js';

export async function recordAuditLog(
  {
    actorUserId = null,
    actorRole = null,
    action,
    entityType,
    entityId = null,
    metadata = null,
    ipAddress = null,
  },
  connection = null
) {
  const sql = `
    INSERT INTO audit_logs (
      actor_user_id,
      actor_role,
      action,
      entity_type,
      entity_id,
      metadata,
      ip_address
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `;

  const sanitizedMetadata = metadata ? JSON.stringify(redactPii(metadata)) : null;
  const params = [
    actorUserId,
    actorRole,
    action,
    entityType,
    entityId,
    sanitizedMetadata,
    ipAddress,
  ];

  if (connection) {
    const [result] = await connection.execute(sql, params);
    return result.insertId;
  }

  const result = await defaultQuery(sql, params);
  return result.insertId;
}
