import { BrowserRouter, Link, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext.jsx';
import { PublicQueuePage } from './pages/PublicQueuePage.jsx';
import { StaffLoginPage } from './pages/StaffLoginPage.jsx';
import { StaffDashboardPage } from './pages/StaffDashboardPage.jsx';

function AppShell() {
  const { isAuthenticated, logout } = useAuth();

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <Link to="/" className="text-lg font-bold tracking-tight text-teal-700">
            MediQueue
          </Link>
          <nav className="flex flex-wrap items-center gap-3 text-sm font-medium text-slate-700 sm:gap-4">
            <Link to="/" className="hover:text-teal-700">
              Queue Display
            </Link>
            {isAuthenticated ? (
              <>
                <Link to="/staff" className="hover:text-teal-700">
                  Staff Console
                </Link>
                <button
                  type="button"
                  onClick={logout}
                  className="rounded-lg border border-slate-300 px-3 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                >
                  Sign Out
                </button>
              </>
            ) : (
              <Link
                to="/login"
                className="rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-800"
              >
                Staff Login
              </Link>
            )}
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-8">
        <Routes>
          <Route path="/" element={<PublicQueuePage />} />
          <Route path="/login" element={<StaffLoginPage />} />
          <Route path="/staff" element={<StaffDashboardPage />} />
        </Routes>
      </main>
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <AppShell />
      </BrowserRouter>
    </AuthProvider>
  );
}
