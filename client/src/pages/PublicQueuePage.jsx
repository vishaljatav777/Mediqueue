import { useCallback, useEffect, useState } from 'react';
import { Activity, Clock, Search } from 'lucide-react';
import {
  fetchDepartments,
  fetchHealth,
  fetchPublicQueues,
  trackPublicToken,
} from '../services/api.js';
import { getSocket } from '../services/socket.js';

const PRIORITY_BADGE = {
  emergency: 'bg-rose-100 text-rose-800',
  priority: 'bg-amber-100 text-amber-800',
  normal: 'bg-slate-100 text-slate-700',
};

export function PublicQueuePage() {
  const [healthStatus, setHealthStatus] = useState('checking');
  const [socketConnected, setSocketConnected] = useState(false);
  const [departments, setDepartments] = useState([]);
  const [selectedDepartment, setSelectedDepartment] = useState('');
  const [tokens, setTokens] = useState([]);
  const [trackInput, setTrackInput] = useState('');
  const [trackedResult, setTrackedResult] = useState(null);
  const [trackError, setTrackError] = useState('');

  const loadQueue = useCallback(async (deptId) => {
    try {
      const res = await fetchPublicQueues(deptId || undefined);
      setTokens(res.tokens || []);
    } catch {
      // Keep current view if refresh fails
    }
  }, []);

  useEffect(() => {
    let active = true;

    fetchHealth()
      .then((res) => {
        if (active) setHealthStatus(res.status === 'ok' ? 'online' : 'degraded');
      })
      .catch(() => {
        if (active) setHealthStatus('offline');
      });

    fetchDepartments()
      .then((res) => {
        if (active) setDepartments(res.departments || []);
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    loadQueue(selectedDepartment);

    const socket = getSocket();
    const onConnect = () => {
      setSocketConnected(true);
      if (selectedDepartment) {
        socket.emit('queue:subscribe', Number(selectedDepartment));
      }
    };
    const onDisconnect = () => setSocketConnected(false);
    const onQueueChange = () => loadQueue(selectedDepartment);

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('queue:token_issued', onQueueChange);
    socket.on('queue:token_updated', onQueueChange);
    socket.connect();

    return () => {
      if (selectedDepartment) {
        socket.emit('queue:unsubscribe', Number(selectedDepartment));
      }
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('queue:token_issued', onQueueChange);
      socket.off('queue:token_updated', onQueueChange);
      socket.disconnect();
    };
  }, [selectedDepartment, loadQueue]);

  async function handleTrackSubmit(event) {
    event.preventDefault();
    setTrackError('');
    setTrackedResult(null);
    if (!trackInput.trim()) return;

    try {
      const res = await trackPublicToken(trackInput.trim().toUpperCase());
      setTrackedResult(res);
    } catch (err) {
      setTrackError(err.message || 'Token not found');
    }
  }

  const nowServing = tokens.filter((t) => t.status === 'called' || t.status === 'in_consultation');
  const waitingList = tokens.filter((t) => t.status === 'waiting');

  return (
    <section className="space-y-6">
      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold text-slate-900">Live Queue Display</h1>
            <p className="mt-1 text-sm text-slate-600">
              Real-time hospital token board. Patient names and phone numbers are never broadcast publicly.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs font-medium">
            <select
              aria-label="Filter by department"
              value={selectedDepartment}
              onChange={(e) => setSelectedDepartment(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700"
            >
              <option value="">All Departments</option>
              {departments.map((dept) => (
                <option key={dept.id} value={dept.id}>
                  {dept.name} ({dept.code})
                </option>
              ))}
            </select>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1.5 text-slate-700">
              <Activity className="h-3.5 w-3.5 text-teal-600" />
              API: {healthStatus}
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1.5 text-slate-700">
              <Clock className="h-3.5 w-3.5 text-teal-600" />
              Live: {socketConnected ? 'connected' : 'standby'}
            </span>
          </div>
        </div>
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="text-base font-semibold text-slate-900">Track Your Token</h2>
        <form onSubmit={handleTrackSubmit} className="mt-3 flex flex-wrap gap-3">
          <input
            type="text"
            value={trackInput}
            onChange={(e) => setTrackInput(e.target.value.toUpperCase())}
            placeholder="Enter token (e.g. GEN-001)"
            className="w-64 rounded-lg border border-slate-300 px-3 py-2 text-sm uppercase"
          />
          <button
            type="submit"
            className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800"
          >
            <Search className="h-4 w-4" />
            Check Status
          </button>
        </form>

        {trackError ? (
          <p className="mt-3 text-sm text-rose-700">{trackError}</p>
        ) : null}

        {trackedResult ? (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-teal-200 bg-teal-50 px-4 py-3 text-sm">
            <div>
              <span className="font-bold text-teal-900">{trackedResult.token.tokenNumber}</span>
              <span className="ml-2 text-teal-800">· {trackedResult.token.departmentName}</span>
            </div>
            <div className="font-medium text-teal-900">
              Status: <span className="uppercase">{trackedResult.token.status.replace('_', ' ')}</span>
              {trackedResult.token.status === 'waiting'
                ? ` · ${trackedResult.aheadCount} ahead`
                : ''}
            </div>
          </div>
        ) : null}
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="text-lg font-semibold text-slate-900">Now Serving</h2>
          {nowServing.length === 0 ? (
            <p className="mt-4 text-sm text-slate-500">No tokens currently called or in consultation.</p>
          ) : (
            <div className="mt-4 space-y-3">
              {nowServing.map((t) => (
                <div
                  key={t.id}
                  className="flex items-center justify-between rounded-xl border border-teal-200 bg-teal-50/70 p-4"
                >
                  <div>
                    <p className="text-xl font-bold text-teal-900">{t.tokenNumber}</p>
                    <p className="text-xs text-slate-600">
                      {t.departmentName}
                      {t.assignedDoctorName ? ` · ${t.assignedDoctorName}` : ''}
                    </p>
                  </div>
                  <span className="rounded-full bg-teal-700 px-3 py-1 text-xs font-semibold uppercase text-white">
                    {t.status.replace('_', ' ')}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="text-lg font-semibold text-slate-900">Waiting Queue ({waitingList.length})</h2>
          {waitingList.length === 0 ? (
            <p className="mt-4 text-sm text-slate-500">No patients currently waiting.</p>
          ) : (
            <div className="mt-4 space-y-2.5">
              {waitingList.map((t) => (
                <div
                  key={t.id}
                  className="flex items-center justify-between rounded-xl border border-slate-200 px-4 py-3"
                >
                  <div>
                    <p className="font-semibold text-slate-900">{t.tokenNumber}</p>
                    <p className="text-xs text-slate-500">{t.departmentName}</p>
                  </div>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-semibold uppercase ${
                      PRIORITY_BADGE[t.priority] || PRIORITY_BADGE.normal
                    }`}
                  >
                    {t.priority}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
