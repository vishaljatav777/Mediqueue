import { useEffect, useState } from 'react';
import { Activity, Clock, ShieldCheck } from 'lucide-react';
import { fetchHealth } from '../services/api.js';
import { getSocket } from '../services/socket.js';

export function PublicQueuePage() {
  const [healthStatus, setHealthStatus] = useState('checking');
  const [socketConnected, setSocketConnected] = useState(false);

  useEffect(() => {
    let active = true;

    fetchHealth()
      .then((res) => {
        if (active) {
          setHealthStatus(res.status === 'ok' ? 'online' : 'degraded');
        }
      })
      .catch(() => {
        if (active) {
          setHealthStatus('offline');
        }
      });

    const socket = getSocket();
    const onConnect = () => setSocketConnected(true);
    const onDisconnect = () => setSocketConnected(false);

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.connect();

    return () => {
      active = false;
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.disconnect();
    };
  }, []);

  return (
    <section className="space-y-6">
      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold text-slate-900">Live Queue Display</h1>
            <p className="mt-1 text-sm text-slate-600">
              Real-time hospital token board. Patient contact details are never exposed on public channels.
            </p>
          </div>
          <div className="flex items-center gap-3 text-xs font-medium">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1.5 text-slate-700">
              <Activity className="h-3.5 w-3.5 text-teal-600" />
              API: {healthStatus}
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1.5 text-slate-700">
              <Clock className="h-3.5 w-3.5 text-teal-600" />
              Live Feed: {socketConnected ? 'connected' : 'standby'}
            </span>
          </div>
        </div>
      </div>

      <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center">
        <ShieldCheck className="mx-auto h-10 w-10 text-teal-600" />
        <h2 className="mt-3 text-lg font-medium text-slate-900">Queue Module Ready for Token Endpoints</h2>
        <p className="mx-auto mt-1 max-w-md text-sm text-slate-600">
          Public department queues and active token boards will stream here once token issuance and queue APIs are connected.
        </p>
      </div>
    </section>
  );
}
