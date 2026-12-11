import { query as defaultQuery } from '../config/db.js';
import { redactPii } from '../utils/logger.js';

export async function recordAuditLog(
  {
    branchId = null,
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
      branch_id,
      actor_user_id,
      actor_role,
      action,
      entity_type,
      entity_id,
      metadata,
      ip_address
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `;

  const sanitizedMetadata = metadata ? JSON.stringify(redactPii(metadata)) : null;
  const params = [
    branchId,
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

function parseMetadata(raw) {
  if (!raw) return null;
  if (typeof raw === 'string') {
    try {
      return redactPii(JSON.parse(raw));
    } catch {
      return null;
    }
  }
  return redactPii(raw);
}

export function createAuditService({ query = defaultQuery } = {}) {
  return {
    async listAuditLogs({ branchId = null, action, entityType, limit = 50, offset = 0 } = {}) {
      const safeLimit = Math.min(Math.max(Number.parseInt(limit, 10) || 50, 1), 100);
      const safeOffset = Math.max(Number.parseInt(offset, 10) || 0, 0);

      const conditions = [];
      const params = [];

      if (branchId !== null && branchId !== undefined) {
        conditions.push('a.branch_id = ?');
        params.push(branchId);
      }
      if (action) {
        conditions.push('a.action = ?');
        params.push(action);
      }
      if (entityType) {
        conditions.push('a.entity_type = ?');
        params.push(entityType);
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const rows = await query(
        `SELECT a.id, a.branch_id, a.actor_user_id, a.actor_role, a.action, a.entity_type,
                a.entity_id, a.metadata, a.ip_address, a.created_at,
                u.full_name AS actor_name
           FROM audit_logs a
           LEFT JOIN staff_users u ON u.id = a.actor_user_id
           ${whereClause}
          ORDER BY a.created_at DESC, a.id DESC
          LIMIT ${safeLimit} OFFSET ${safeOffset}`,
        params
      );

      return rows.map((row) => ({
        id: row.id,
        branchId: row.branch_id ?? null,
        actorUserId: row.actor_user_id ?? null,
        actorName: row.actor_name ?? null,
        actorRole: row.actor_role ?? null,
        action: row.action,
        entityType: row.entity_type,
        entityId: row.entity_id ?? null,
        metadata: parseMetadata(row.metadata),
        ipAddress: row.ip_address ?? null,
        createdAt: row.created_at,
      }));
    },
  };
}

export const auditService = createAuditService();
