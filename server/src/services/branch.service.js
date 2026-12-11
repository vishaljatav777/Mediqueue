import { query as defaultQuery } from '../config/db.js';
import { getBranchDefaults } from '../config/env.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../utils/errors.js';

export function mapBranch(row) {
  if (!row) {
    return null;
  }

  return {
    id: row.id,
    code: row.code,
    name: row.name,
    timezone: row.timezone,
    isActive: Boolean(row.is_active),
  };
}

export function assertStaffBranchAccess(actorBranchId, requestedBranchId) {
  if (
    requestedBranchId !== undefined &&
    requestedBranchId !== null &&
    Number(requestedBranchId) !== Number(actorBranchId)
  ) {
    throw new ForbiddenError('Cross-branch access denied');
  }
}

export function createBranchService({
  query = defaultQuery,
  branchDefaultsProvider = getBranchDefaults,
} = {}) {
  return {
    async resolvePublicBranchContext({ branchId, branchCode } = {}) {
      let rows;
      if (branchId !== undefined && branchId !== null) {
        rows = await query(
          `SELECT id, code, name, timezone, is_active
             FROM branches
            WHERE id = ? AND is_active = 1
            LIMIT 1`,
          [branchId]
        );
      } else {
        const targetCode = branchCode
          ? String(branchCode).trim().toUpperCase()
          : branchDefaultsProvider().defaultBranchCode;

        rows = await query(
          `SELECT id, code, name, timezone, is_active
             FROM branches
            WHERE code = ? AND is_active = 1
            LIMIT 1`,
          [targetCode]
        );
      }

      if (!rows || rows.length === 0) {
        throw new NotFoundError('Hospital branch not found or inactive');
      }

      return mapBranch(rows[0]);
    },

    async getActiveBranchById(branchId, connection = null) {
      const sql = `SELECT id, code, name, timezone, is_active FROM branches WHERE id = ? LIMIT 1`;
      let rows;
      if (connection) {
        [rows] = await connection.execute(sql, [branchId]);
      } else {
        rows = await query(sql, [branchId]);
      }

      if (!rows || rows.length === 0) {
        throw new NotFoundError('Hospital branch not found');
      }
      if (!rows[0].is_active) {
        throw new ConflictError('Hospital branch is inactive');
      }
      return mapBranch(rows[0]);
    },
  };
}

export const branchService = createBranchService();
