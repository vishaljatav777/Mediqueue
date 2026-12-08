const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000/api';

export class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function apiRequest(path, { method = 'GET', body, token } = {}) {
  const headers = {
    'Content-Type': 'application/json',
  };

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const response = await fetch(`${API_BASE_URL}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new ApiError(
      data?.error?.message || 'Request failed',
      response.status,
      data?.error?.code || 'REQUEST_FAILED'
    );
  }

  return data;
}

export function fetchHealth() {
  return apiRequest('/health');
}

export function loginStaff(credentials) {
  return apiRequest('/auth/login', { method: 'POST', body: credentials });
}

export function fetchCurrentStaff(token) {
  return apiRequest('/auth/me', { token });
}

export function fetchDepartments() {
  return apiRequest('/departments');
}

export function fetchAllDepartments(token) {
  return apiRequest('/departments/all', { token });
}

export function createDepartment(payload, token) {
  return apiRequest('/departments', { method: 'POST', body: payload, token });
}

export function updateDepartment(id, payload, token) {
  return apiRequest(`/departments/${id}`, { method: 'PATCH', body: payload, token });
}

export function fetchStaffUsers(token) {
  return apiRequest('/staff', { token });
}

export function createStaffUser(payload, token) {
  return apiRequest('/staff', { method: 'POST', body: payload, token });
}

export function updateStaffStatus(id, isActive, token) {
  return apiRequest(`/staff/${id}/status`, { method: 'PATCH', body: { isActive }, token });
}

export function fetchPublicQueues(departmentId) {
  const query = departmentId ? `?departmentId=${encodeURIComponent(departmentId)}` : '';
  return apiRequest(`/queues/public${query}`);
}

export function trackPublicToken(tokenNumber) {
  return apiRequest(`/tokens/track?tokenNumber=${encodeURIComponent(tokenNumber)}`);
}

export function fetchStaffTokens({ departmentId, status } = {}, token) {
  const params = new URLSearchParams();
  if (departmentId) params.set('departmentId', String(departmentId));
  if (status) params.set('status', status);
  const qs = params.toString();
  return apiRequest(`/tokens${qs ? `?${qs}` : ''}`, { token });
}

export function issueToken(payload, token) {
  return apiRequest('/tokens', { method: 'POST', body: payload, token });
}

export function callNextToken(departmentId, token) {
  return apiRequest('/tokens/call-next', { method: 'POST', body: { departmentId }, token });
}

export function updateTokenStatus(tokenId, payload, token) {
  return apiRequest(`/tokens/${tokenId}/status`, { method: 'PATCH', body: payload, token });
}

export function fetchAuditLogs({ limit = 25, offset = 0 } = {}, token) {
  return apiRequest(`/audit-logs?limit=${limit}&offset=${offset}`, { token });
}
