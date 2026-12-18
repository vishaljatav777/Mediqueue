/**
 * Allowlist sanitizer for public Socket.IO queue events.
 * Guarantees patient phone numbers, names, clinical notes, reassignment reasons,
 * and internal operational details never leave the server on public real-time channels.
 */
export function sanitizePublicToken(token) {
  if (!token || typeof token !== 'object') {
    return null;
  }

  return {
    id: token.id,
    branchId: token.branchId ?? token.branch_id ?? null,
    departmentId: token.departmentId ?? token.department_id ?? null,
    departmentCode: token.departmentCode ?? token.department_code ?? null,
    departmentName: token.departmentName ?? token.department_name ?? null,
    tokenNumber: token.tokenNumber ?? token.token_number,
    sequenceNumber: token.sequenceNumber ?? token.sequence_number,
    priority: token.priority,
    status: token.status,
    assignedDoctorId: token.assignedDoctorId ?? token.assigned_doctor_id ?? null,
    assignedDoctorName: token.assignedDoctorName ?? token.assigned_doctor_name ?? null,
    reassignmentRequired: Boolean(token.reassignmentRequired ?? token.reassignment_required),
    calledAt: token.calledAt ?? token.called_at ?? null,
    startedAt: token.startedAt ?? token.started_at ?? null,
    completedAt: token.completedAt ?? token.completed_at ?? null,
    createdAt: token.createdAt ?? token.created_at ?? null,
  };
}

export function sanitizePublicQueuePayload(payload = {}) {
  const sanitized = {
    eventType: payload.eventType ?? 'queue:updated',
    branchId: payload.branchId ?? payload.branch_id ?? null,
    departmentId: payload.departmentId ?? payload.department_id ?? null,
    timestamp: payload.timestamp ?? new Date().toISOString(),
  };

  if (payload.token) {
    sanitized.token = sanitizePublicToken(payload.token);
  }

  if (Array.isArray(payload.tokens)) {
    sanitized.tokens = payload.tokens.map(sanitizePublicToken).filter(Boolean);
  }

  return sanitized;
}
