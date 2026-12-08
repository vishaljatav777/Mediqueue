import { Navigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';

export function StaffDashboardPage() {
  const { isAuthenticated, user } = useAuth();

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
      <h1 className="text-xl font-semibold text-slate-900">Staff Queue Console</h1>
      <p className="mt-1 text-sm text-slate-600">
        Signed in as {user?.fullName} ({user?.role}). All staff operations are verified by backend JWT &amp; RBAC.
      </p>
    </section>
  );
}
