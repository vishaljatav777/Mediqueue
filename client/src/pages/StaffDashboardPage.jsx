import { useCallback, useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { Building2, ClipboardList, History, PhoneCall, Shield, Users } from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import {
  callNextToken,
  createDepartment,
  createStaffUser,
  fetchAllDepartments,
  fetchAuditLogs,
  fetchCurrentStaff,
  fetchDepartments,
  fetchStaffTokens,
  fetchStaffUsers,
  issueToken,
  updateDepartment,
  updateStaffStatus,
  updateTokenStatus,
} from '../services/api.js';
import { getSocket } from '../services/socket.js';

export function StaffDashboardPage() {
  const { isAuthenticated, token, user, logout } = useAuth();
  const [profile, setProfile] = useState(user);
  const [departments, setDepartments] = useState([]);
  const [staffList, setStaffList] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);
  const [queueTokens, setQueueTokens] = useState([]);
  const [selectedDeptId, setSelectedDeptId] = useState('');
  const [selectedStatus, setSelectedStatus] = useState('');
  const [loadingConsole, setLoadingConsole] = useState(true);
  const [loadingTokens, setLoadingTokens] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const [error, setError] = useState('');
  const [deptForm, setDeptForm] = useState({ code: '', name: '' });
  const [staffForm, setStaffForm] = useState({
    fullName: '',
    email: '',
    password: '',
    role: 'receptionist',
    departmentId: '',
  });
  const [tokenForm, setTokenForm] = useState({
    departmentId: '',
    patientName: '',
    patientPhone: '',
    priority: 'normal',
    notes: '',
  });

  const refreshAuditIfAdmin = useCallback(
    async (role) => {
      if (role !== 'admin' || !token) return;
      try {
        const res = await fetchAuditLogs({ limit: 25 }, token);
        setAuditLogs(res.logs || []);
      } catch {
        // Non-blocking audit refresh
      }
    },
    [token]
  );

  const refreshTokens = useCallback(
    async (deptFilter, statusFilter, { silent = false } = {}) => {
      if (!token) return;
      if (!silent) {
        setLoadingTokens(true);
      }
      try {
        const res = await fetchStaffTokens(
          {
            departmentId: deptFilter ? Number(deptFilter) : undefined,
            status: statusFilter || undefined,
          },
          token
        );
        setQueueTokens(res.tokens || []);
      } catch (err) {
        if (err.status === 401 || err.status === 403) {
          logout();
          return;
        }
        setError(err.message || 'Failed to load tokens');
      } finally {
        if (!silent) {
          setLoadingTokens(false);
        }
      }
    },
    [token, logout]
  );

  useEffect(() => {
    if (!token) return;
    let active = true;

    async function loadConsole() {
      setLoadingConsole(true);
      setError('');
      try {
        const meRes = await fetchCurrentStaff(token);
        if (!active) return;
        setProfile(meRes.user);

        const defaultDept = meRes.user.departmentId ? String(meRes.user.departmentId) : '';
        setSelectedDeptId(defaultDept);

        if (meRes.user.role === 'admin') {
          const [deptRes, staffRes, auditRes] = await Promise.all([
            fetchAllDepartments(token),
            fetchStaffUsers(token),
            fetchAuditLogs({ limit: 25 }, token),
          ]);
          if (!active) return;
          setDepartments(deptRes.departments);
          setStaffList(staffRes.staff);
          setAuditLogs(auditRes.logs || []);
          const activeDept = deptRes.departments.find((d) => d.isActive) || deptRes.departments[0];
          if (activeDept) {
            setTokenForm((f) => ({ ...f, departmentId: f.departmentId || String(activeDept.id) }));
          }
        } else {
          const deptRes = await fetchDepartments();
          if (!active) return;
          setDepartments(deptRes.departments);
          const initialDept = defaultDept || (deptRes.departments[0] ? String(deptRes.departments[0].id) : '');
          setTokenForm((f) => ({ ...f, departmentId: f.departmentId || initialDept }));
        }
      } catch (err) {
        if (!active) return;
        if (err.status === 401 || err.status === 403) {
          logout();
          return;
        }
        setError(err.message || 'Failed to load staff console');
      } finally {
        if (active) {
          setLoadingConsole(false);
        }
      }
    }

    loadConsole();
    return () => {
      active = false;
    };
  }, [token, logout]);

  useEffect(() => {
    if (!token) return;
    refreshTokens(selectedDeptId, selectedStatus);

    const socket = getSocket();
    const onQueueChange = () => refreshTokens(selectedDeptId, selectedStatus, { silent: true });
    socket.on('queue:token_issued', onQueueChange);
    socket.on('queue:token_updated', onQueueChange);
    socket.connect();

    return () => {
      socket.off('queue:token_issued', onQueueChange);
      socket.off('queue:token_updated', onQueueChange);
      socket.disconnect();
    };
  }, [token, selectedDeptId, selectedStatus, refreshTokens]);

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  async function handleIssueToken(event) {
    event.preventDefault();
    setError('');
    setBusyAction(true);
    try {
      await issueToken(
        {
          ...tokenForm,
          departmentId: Number(tokenForm.departmentId),
          notes: tokenForm.notes || undefined,
        },
        token
      );
      setTokenForm((f) => ({ ...f, patientName: '', patientPhone: '', priority: 'normal', notes: '' }));
      await Promise.all([
        refreshTokens(selectedDeptId, selectedStatus),
        refreshAuditIfAdmin(profile?.role),
      ]);
    } catch (err) {
      setError(err.message || 'Failed to issue token');
    } finally {
      setBusyAction(false);
    }
  }

  async function handleCallNext() {
    setError('');
    const targetDept = Number(selectedDeptId || profile?.departmentId || 0);
    if (!targetDept) {
      setError('Please select a specific department before calling the next patient');
      return;
    }

    setBusyAction(true);
    try {
      await callNextToken(targetDept, token);
      await Promise.all([
        refreshTokens(selectedDeptId, selectedStatus),
        refreshAuditIfAdmin(profile?.role),
      ]);
    } catch (err) {
      setError(err.message || 'Failed to call next token');
    } finally {
      setBusyAction(false);
    }
  }

  async function handleStatusAction(tokenId, status) {
    setError('');
    setBusyAction(true);
    try {
      await updateTokenStatus(tokenId, { status }, token);
      await Promise.all([
        refreshTokens(selectedDeptId, selectedStatus),
        refreshAuditIfAdmin(profile?.role),
      ]);
    } catch (err) {
      setError(err.message || 'Failed to update token status');
    } finally {
      setBusyAction(false);
    }
  }

  async function handleCreateDepartment(event) {
    event.preventDefault();
    setError('');
    setBusyAction(true);
    try {
      const { department } = await createDepartment(deptForm, token);
      setDepartments((prev) => [...prev, department].sort((a, b) => a.name.localeCompare(b.name)));
      setDeptForm({ code: '', name: '' });
      await refreshAuditIfAdmin(profile?.role);
    } catch (err) {
      setError(err.message || 'Failed to create department');
    } finally {
      setBusyAction(false);
    }
  }

  async function handleToggleDepartment(dept) {
    setError('');
    setBusyAction(true);
    try {
      const { department } = await updateDepartment(dept.id, { isActive: !dept.isActive }, token);
      setDepartments((prev) => prev.map((item) => (item.id === department.id ? department : item)));
      await refreshAuditIfAdmin(profile?.role);
    } catch (err) {
      setError(err.message || 'Failed to update department');
    } finally {
      setBusyAction(false);
    }
  }

  async function handleCreateStaff(event) {
    event.preventDefault();
    setError('');
    setBusyAction(true);
    try {
      const payload = {
        fullName: staffForm.fullName,
        email: staffForm.email,
        password: staffForm.password,
        role: staffForm.role,
        departmentId: staffForm.departmentId ? Number(staffForm.departmentId) : null,
      };
      const { user: created } = await createStaffUser(payload, token);
      setStaffList((prev) => [created, ...prev]);
      setStaffForm({
        fullName: '',
        email: '',
        password: '',
        role: 'receptionist',
        departmentId: '',
      });
      await refreshAuditIfAdmin(profile?.role);
    } catch (err) {
      setError(err.message || 'Failed to create staff account');
    } finally {
      setBusyAction(false);
    }
  }

  async function handleToggleStaff(member) {
    setError('');
    setBusyAction(true);
    try {
      const { user: updated } = await updateStaffStatus(member.id, !member.isActive, token);
      setStaffList((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      await refreshAuditIfAdmin(profile?.role);
    } catch (err) {
      setError(err.message || 'Failed to update staff status');
    } finally {
      setBusyAction(false);
    }
  }

  const canIssueTokens = profile?.role === 'admin' || profile?.role === 'receptionist';

  return (
    <section className="space-y-6">
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-semibold text-slate-900">Staff Queue Console</h1>
            <p className="mt-1 text-sm text-slate-600">
              {loadingConsole ? (
                'Verifying staff session...'
              ) : (
                <>
                  Signed in as <span className="font-medium text-slate-900">{profile?.fullName}</span> (
                  <span className="uppercase">{profile?.role}</span>
                  {profile?.departmentName ? ` · ${profile.departmentName}` : ''})
                </>
              )}
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-teal-50 px-3 py-1 text-xs font-semibold text-teal-800">
            <Shield className="h-3.5 w-3.5" />
            JWT + Backend RBAC Verified
          </span>
        </div>
      </div>

      {error ? (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700"
        >
          {error}
        </div>
      ) : null}

      {canIssueTokens ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
          <div className="flex items-center gap-2 text-slate-900">
            <ClipboardList className="h-5 w-5 text-teal-700" />
            <h2 className="text-lg font-semibold">Issue Patient Token</h2>
          </div>

          <form onSubmit={handleIssueToken} className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <select
              aria-label="Token department"
              required
              value={tokenForm.departmentId}
              onChange={(e) => setTokenForm((f) => ({ ...f, departmentId: e.target.value }))}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="">Select department</option>
              {departments
                .filter((d) => d.isActive)
                .map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.code})
                  </option>
                ))}
            </select>
            <input
              type="text"
              required
              value={tokenForm.patientName}
              onChange={(e) => setTokenForm((f) => ({ ...f, patientName: e.target.value }))}
              placeholder="Patient full name"
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="tel"
              required
              value={tokenForm.patientPhone}
              onChange={(e) => setTokenForm((f) => ({ ...f, patientPhone: e.target.value }))}
              placeholder="Phone number"
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <select
              aria-label="Token priority"
              value={tokenForm.priority}
              onChange={(e) => setTokenForm((f) => ({ ...f, priority: e.target.value }))}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="normal">Normal</option>
              <option value="priority">Priority</option>
              <option value="emergency">Emergency</option>
            </select>
            <button
              type="submit"
              disabled={busyAction}
              className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {busyAction ? 'Working...' : 'Generate Token'}
            </button>
          </form>
        </div>
      ) : null}

      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-slate-900">
            <PhoneCall className="h-5 w-5 text-teal-700" />
            <h2 className="text-lg font-semibold">Today&apos;s Queue</h2>
          </div>

          <div className="flex w-full flex-wrap items-center gap-3 sm:w-auto">
            {!(profile?.role === 'doctor' && profile?.departmentId) ? (
              <select
                aria-label="Filter queue by department"
                value={selectedDeptId}
                onChange={(e) => setSelectedDeptId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm sm:w-auto"
              >
                <option value="">All Departments</option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.code})
                  </option>
                ))}
              </select>
            ) : null}
            <select
              aria-label="Filter queue by status"
              value={selectedStatus}
              onChange={(e) => setSelectedStatus(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm sm:w-auto"
            >
              <option value="">All Statuses</option>
              <option value="waiting">Waiting</option>
              <option value="called">Called</option>
              <option value="in_consultation">In Consultation</option>
              <option value="skipped">Skipped / No-Show</option>
              <option value="completed">Completed</option>
              <option value="cancelled">Cancelled</option>
            </select>
            <button
              type="button"
              disabled={busyAction}
              onClick={handleCallNext}
              className="w-full rounded-lg bg-teal-700 px-4 py-1.5 text-sm font-semibold text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
            >
              Call Next
            </button>
          </div>
        </div>

        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
              <tr>
                <th className="py-2 pr-4">Token</th>
                <th className="py-2 pr-4">Patient</th>
                <th className="py-2 pr-4">Phone</th>
                <th className="py-2 pr-4">Priority</th>
                <th className="py-2 pr-4">Status</th>
                <th className="py-2">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loadingTokens ? (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-slate-500">
                    Loading today&apos;s queue...
                  </td>
                </tr>
              ) : queueTokens.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-slate-500">
                    No tokens recorded today for the selected view.
                  </td>
                </tr>
              ) : (
                queueTokens.map((item) => (
                  <tr key={item.id}>
                    <td className="py-2.5 pr-4 font-semibold text-teal-800">{item.tokenNumber}</td>
                    <td className="py-2.5 pr-4 text-slate-900">{item.patientName}</td>
                    <td className="py-2.5 pr-4 text-slate-600">{item.patientPhone}</td>
                    <td className="py-2.5 pr-4 uppercase text-slate-700">{item.priority}</td>
                    <td className="py-2.5 pr-4 uppercase text-slate-700">
                      {item.status === 'skipped' ? 'SKIPPED / NO-SHOW' : item.status.replace('_', ' ')}
                    </td>
                    <td className="flex flex-wrap gap-1.5 py-2.5">
                      {item.status === 'waiting' || item.status === 'skipped' ? (
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() => handleStatusAction(item.id, 'called')}
                          className="rounded bg-teal-50 px-2 py-1 text-xs font-semibold text-teal-800 hover:bg-teal-100 disabled:opacity-50"
                        >
                          Call
                        </button>
                      ) : null}
                      {item.status === 'skipped' ? (
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() => handleStatusAction(item.id, 'waiting')}
                          className="rounded bg-sky-50 px-2 py-1 text-xs font-semibold text-sky-800 hover:bg-sky-100 disabled:opacity-50"
                        >
                          Re-queue
                        </button>
                      ) : null}
                      {item.status === 'called' ? (
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() => handleStatusAction(item.id, 'in_consultation')}
                          className="rounded bg-indigo-50 px-2 py-1 text-xs font-semibold text-indigo-800 hover:bg-indigo-100 disabled:opacity-50"
                        >
                          Start
                        </button>
                      ) : null}
                      {item.status === 'in_consultation' ? (
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() => handleStatusAction(item.id, 'completed')}
                          className="rounded bg-emerald-50 px-2 py-1 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
                        >
                          Complete
                        </button>
                      ) : null}
                      {item.status === 'waiting' || item.status === 'called' ? (
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() => handleStatusAction(item.id, 'skipped')}
                          className="rounded bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-800 hover:bg-amber-100 disabled:opacity-50"
                        >
                          Skip / No-Show
                        </button>
                      ) : null}
                      {canIssueTokens &&
                      item.status !== 'completed' &&
                      item.status !== 'cancelled' ? (
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() => handleStatusAction(item.id, 'cancelled')}
                          className="rounded bg-rose-50 px-2 py-1 text-xs font-semibold text-rose-800 hover:bg-rose-100 disabled:opacity-50"
                        >
                          Cancel
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
        <div className="flex items-center gap-2 text-slate-900">
          <Building2 className="h-5 w-5 text-teal-700" />
          <h2 className="text-lg font-semibold">Clinical Departments</h2>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {departments.map((dept) => (
            <div
              key={dept.id}
              className="flex items-center justify-between rounded-xl border border-slate-200 p-3"
            >
              <div>
                <p className="text-xs font-semibold text-teal-700">{dept.code}</p>
                <p className="text-sm font-medium text-slate-900">{dept.name}</p>
              </div>
              {profile?.role === 'admin' ? (
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() => handleToggleDepartment(dept)}
                  className={`rounded-md px-2.5 py-1 text-xs font-semibold disabled:opacity-50 ${
                    dept.isActive
                      ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {dept.isActive ? 'Active' : 'Inactive'}
                </button>
              ) : null}
            </div>
          ))}
        </div>

        {profile?.role === 'admin' ? (
          <form onSubmit={handleCreateDepartment} className="mt-5 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
            <input
              type="text"
              required
              value={deptForm.code}
              onChange={(e) => setDeptForm((f) => ({ ...f, code: e.target.value.toUpperCase() }))}
              placeholder="Code (e.g. ENT)"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm sm:w-36"
            />
            <input
              type="text"
              required
              value={deptForm.name}
              onChange={(e) => setDeptForm((f) => ({ ...f, name: e.target.value }))}
              placeholder="Department name"
              className="min-w-[200px] flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <button
              type="submit"
              disabled={busyAction}
              className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
            >
              Add Department
            </button>
          </form>
        ) : null}
      </div>

      {profile?.role === 'admin' ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
          <div className="flex items-center gap-2 text-slate-900">
            <Users className="h-5 w-5 text-teal-700" />
            <h2 className="text-lg font-semibold">Staff Accounts</h2>
          </div>

          <form onSubmit={handleCreateStaff} className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <input
              type="text"
              required
              value={staffForm.fullName}
              onChange={(e) => setStaffForm((f) => ({ ...f, fullName: e.target.value }))}
              placeholder="Full name"
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="email"
              required
              value={staffForm.email}
              onChange={(e) => setStaffForm((f) => ({ ...f, email: e.target.value }))}
              placeholder="Email"
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="password"
              required
              minLength={8}
              value={staffForm.password}
              onChange={(e) => setStaffForm((f) => ({ ...f, password: e.target.value }))}
              placeholder="Password (min 8)"
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <select
              value={staffForm.role}
              onChange={(e) => setStaffForm((f) => ({ ...f, role: e.target.value }))}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="receptionist">Receptionist</option>
              <option value="doctor">Doctor</option>
              <option value="admin">Admin</option>
            </select>
            <div className="flex gap-2">
              <select
                value={staffForm.departmentId}
                onChange={(e) => setStaffForm((f) => ({ ...f, departmentId: e.target.value }))}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="">No department</option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.code}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                disabled={busyAction}
                className="shrink-0 rounded-lg bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
              >
                Add
              </button>
            </div>
          </form>

          <div className="mt-5 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 text-xs uppercase text-slate-500">
                <tr>
                  <th className="py-2 pr-4">Name</th>
                  <th className="py-2 pr-4">Email</th>
                  <th className="py-2 pr-4">Role</th>
                  <th className="py-2 pr-4">Department</th>
                  <th className="py-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {staffList.map((member) => (
                  <tr key={member.id}>
                    <td className="py-2.5 pr-4 font-medium text-slate-900">{member.fullName}</td>
                    <td className="py-2.5 pr-4 text-slate-600">{member.email}</td>
                    <td className="py-2.5 pr-4 uppercase text-slate-700">{member.role}</td>
                    <td className="py-2.5 pr-4 text-slate-600">{member.departmentCode || '—'}</td>
                    <td className="py-2.5">
                      <button
                        type="button"
                        disabled={busyAction || member.id === profile?.id}
                        onClick={() => handleToggleStaff(member)}
                        className={`rounded-md px-2.5 py-1 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50 ${
                          member.isActive
                            ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                            : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                        }`}
                      >
                        {member.isActive ? 'Active' : 'Inactive'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {profile?.role === 'admin' ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-slate-900">
              <History className="h-5 w-5 text-teal-700" />
              <h2 className="text-lg font-semibold">Recent Audit History</h2>
            </div>
            <button
              type="button"
              onClick={() => refreshAuditIfAdmin(profile?.role)}
              className="rounded-lg border border-slate-300 px-3 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              Refresh
            </button>
          </div>

          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 uppercase text-slate-500">
                <tr>
                  <th className="py-2 pr-4">Time</th>
                  <th className="py-2 pr-4">Actor</th>
                  <th className="py-2 pr-4">Action</th>
                  <th className="py-2 pr-4">Entity</th>
                  <th className="py-2">Metadata</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {auditLogs.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-4 text-center text-slate-500">
                      No audit events recorded yet.
                    </td>
                  </tr>
                ) : (
                  auditLogs.map((entry) => (
                    <tr key={entry.id}>
                      <td className="py-2 pr-4 text-slate-600">
                        {new Date(entry.createdAt).toLocaleString()}
                      </td>
                      <td className="py-2 pr-4 text-slate-900">
                        {entry.actorName || 'System'} ({entry.actorRole || 'system'})
                      </td>
                      <td className="py-2 pr-4 font-semibold text-teal-800">{entry.action}</td>
                      <td className="py-2 pr-4 text-slate-700">
                        {entry.entityType}
                        {entry.entityId ? ` #${entry.entityId}` : ''}
                      </td>
                      <td className="py-2 font-mono text-[11px] text-slate-600">
                        {entry.metadata ? JSON.stringify(entry.metadata) : '—'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </section>
  );
}
