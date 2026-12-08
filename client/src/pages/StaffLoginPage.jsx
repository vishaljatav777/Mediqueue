import { Lock } from 'lucide-react';

export function StaffLoginPage() {
  return (
    <section className="mx-auto max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
      <div className="flex items-center gap-2 text-teal-700">
        <Lock className="h-5 w-5" />
        <h1 className="text-xl font-semibold text-slate-900">Staff Sign In</h1>
      </div>
      <p className="mt-2 text-sm text-slate-600">
        Receptionist, doctor, and admin authentication will connect to <code className="rounded bg-slate-100 px-1 py-0.5 text-xs">POST /api/auth/login</code> once staff authentication endpoints are implemented.
      </p>
    </section>
  );
}
