import { useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { Building2, Shield, Users } from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import {
  createDepartment,
  createStaffUser,
  fetchAllDepartments,
  fetchCurrentStaff,
  fetchDepartments,
  fetchStaffUsers,
  updateDepartment,
  updateStaffStatus,
} from '../services/api.js';

export function StaffDashboardPage() {
  const { isAuthenticated, token, user, logout } = useAuth();
  const [profile, setProfile] = useState(user);
  const [departments, setDepartments] = useState([]);
  const [staffList, setStaffList] = useState([]);
  const [error, setError] = useState('');
  const [deptForm, setDeptForm] = useState({ code: '', name: '' });
  const [staffForm, setStaffForm] = useState({
    fullName: '',
    email: '',
    password: '',
    role: 'receptionist',
    departmentId: '',
  });

  useEffect(() => {
    if (!token) return;
    let active = true;

    async function loadConsole() {
      try {
        const meRes = await fetchCurrentStaff(token);
        if (!active) return;
        setProfile(meRes.user);

        if (meRes.user.role === 'admin') {
          const [deptRes, staffRes] = await Promise.all([
            fetchAllDepartments(token),
            fetchStaffUsers(token),
          ]);
          if (!active) return;
          setDepartments(deptRes.departments);
          setStaffList(staffRes.staff);
        } else {
          const deptRes = await fetchDepartments();
          if (!active) return;
          setDepartments(deptRes.departments);
        }
      } catch (err) {
        if (!active) return;
        if (err.status === 401 || err.status === 403) {
          logout();
          return;
        }
        setError(err.message || 'Failed to load staff console');
      }
    }

    loadConsole();
    return () => {
      active = false;
    };
  }, [token, logout]);

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  async function handleCreateDepartment(event) {
    event.preventDefault();
    setError('');
    try {
      const { department } = await createDepartment(deptForm, token);
      setDepartments((prev) => [...prev, department].sort((a, b) => a.name.localeCompare(b.name)));
      setDeptForm({ code: '', name: '' });
    } catch (err) {
      setError(err.message || 'Failed to create department');
    }
  }

  async function handleToggleDepartment(dept) {
    setError('');
    try {
      const { department } = await updateDepartment(dept.id, { isActive: !dept.isActive }, token);
      setDepartments((prev) => prev.map((item) => (item.id === department.id ? department : item)));
    } catch (err) {
      setError(err.message || 'Failed to update department');
    }
  }

  async function handleCreateStaff(event) {
    event.preventDefault();
    setError('');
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
    } catch (err) {
      setError(err.message || 'Failed to create staff account');
    }
  }

  async function handleToggleStaff(member) {
    setError('');
    try {
      const { user: updated } = await updateStaffStatus(member.id, !member.isActive, token);
      setStaffList((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
    } catch (err) {
      setError(err.message || 'Failed to update staff status');
    }
  }

  return (
    <section className="space-y-6">
      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-semibold text-slate-900">Staff Queue Console</h1>
            <p className="mt-1 text-sm text-slate-600">
              Signed in as <span className="font-medium text-slate-900">{profile?.fullName}</span> (
              <span className="uppercase">{profile?.role}</span>
              {profile?.departmentName ? ` · ${profile.departmentName}` : ''})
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

      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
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
                  onClick={() => handleToggleDepartment(dept)}
                  className={`rounded-md px-2.5 py-1 text-xs font-semibold ${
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
          <form onSubmit={handleCreateDepartment} className="mt-5 flex flex-wrap gap-3">
            <input
              type="text"
              required
              value={deptForm.code}
              onChange={(e) => setDeptForm((f) => ({ ...f, code: e.target.value.toUpperCase() }))}
              placeholder="Code (e.g. ENT)"
              className="w-36 rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="text"
              required
              value={deptForm.name}
              onChange={(e) => setDeptForm((f) => ({ ...f, name: e.target.value }))}
              placeholder="Department name"
              className="min-w-[220px] flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <button
              type="submit"
              className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800"
            >
              Add Department
            </button>
          </form>
        ) : null}
      </div>

      {profile?.role === 'admin' ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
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
                className="shrink-0 rounded-lg bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800"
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
                        disabled={member.id === profile?.id}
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
    </section>
  );
}
