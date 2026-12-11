import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../src/context/AuthContext.jsx';
import { StaffLoginPage } from '../src/pages/StaffLoginPage.jsx';
import { StaffDashboardPage } from '../src/pages/StaffDashboardPage.jsx';

function createMockSocket() {
  const handlers = new Map();
  return {
    on: vi.fn((event, cb) => {
      if (!handlers.has(event)) handlers.set(event, new Set());
      handlers.get(event).add(cb);
    }),
    off: vi.fn((event, cb) => {
      handlers.get(event)?.delete(cb);
    }),
    emit: vi.fn(),
    connect: vi.fn(),
    disconnect: vi.fn(),
    trigger(event, payload) {
      handlers.get(event)?.forEach((cb) => cb(payload));
    },
  };
}

let activeMockSocket;
vi.mock('../src/services/socket.js', () => ({
  getSocket: () => activeMockSocket,
}));

function mockJsonResponse(body, status = 200) {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  });
}

function renderStaffApp(initialEntry = '/login') {
  return render(
    <AuthProvider>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/login" element={<StaffLoginPage />} />
          <Route path="/staff" element={<StaffDashboardPage />} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>
  );
}

describe('Staff authentication and queue workflow', () => {
  it('redirects unauthenticated /staff access to /login and handles login errors and success', async () => {
    activeMockSocket = createMockSocket();
    let tokensState = [
      {
        id: 10,
        departmentId: 1,
        tokenNumber: 'GEN-001',
        patientName: 'Asha Devi',
        patientPhone: '9876543210',
        priority: 'normal',
        status: 'waiting',
      },
      {
        id: 11,
        departmentId: 1,
        tokenNumber: 'GEN-002',
        patientName: 'Mohan Lal',
        patientPhone: '9876543211',
        priority: 'normal',
        status: 'skipped',
      },
    ];

    global.fetch = vi.fn((url, options = {}) => {
      const target = String(url);
      const method = options.method || 'GET';

      if (target.endsWith('/auth/login') && method === 'POST') {
        const body = JSON.parse(options.body);
        if (body.password === 'wrong') {
          return mockJsonResponse({ error: { message: 'Invalid email or password' } }, 401);
        }
        return mockJsonResponse({
          token: 'jwt-admin-token',
          user: { id: 1, fullName: 'MediQueue Admin', email: body.email, role: 'admin', departmentId: null },
        });
      }

      if (target.endsWith('/auth/me')) {
        return mockJsonResponse({
          user: { id: 1, fullName: 'MediQueue Admin', email: 'admin@mediqueue.local', role: 'admin', departmentId: null },
        });
      }

      if (target.endsWith('/departments/all')) {
        return mockJsonResponse({
          departments: [{ id: 1, code: 'GEN', name: 'General Medicine', isActive: true }],
        });
      }

      if (target.endsWith('/staff')) {
        return mockJsonResponse({ staff: [] });
      }

      if (target.includes('/audit-logs')) {
        return mockJsonResponse({ logs: [] });
      }

      if (target.includes('/tokens/call-next') && method === 'POST') {
        tokensState = tokensState.map((t) => (t.id === 10 ? { ...t, status: 'called' } : t));
        return mockJsonResponse({ token: tokensState[0] });
      }

      if (target.includes('/tokens/10/status') && method === 'PATCH') {
        const body = JSON.parse(options.body);
        tokensState = tokensState.map((t) => (t.id === 10 ? { ...t, status: body.status } : t));
        return mockJsonResponse({ token: tokensState[0] });
      }

      if (target.includes('/tokens/11/status') && method === 'PATCH') {
        const body = JSON.parse(options.body);
        tokensState = tokensState.map((t) => (t.id === 11 ? { ...t, status: body.status } : t));
        return mockJsonResponse({ token: tokensState[1] });
      }

      if (target.includes('/tokens')) {
        return mockJsonResponse({ tokens: tokensState });
      }

      return mockJsonResponse({});
    });

    renderStaffApp('/staff');
    expect(screen.getByText('Staff Sign In')).toBeInTheDocument();

    // Failed login shows error alert
    fireEvent.change(screen.getByLabelText('Work Email'), { target: { value: 'admin@mediqueue.local' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'wrong' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Invalid email or password');
    });

    // Valid login loads Staff Queue Console
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'CorrectPass!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));

    await waitFor(() => {
      expect(screen.getByText('Staff Queue Console')).toBeInTheDocument();
      expect(screen.getByText('GEN-001')).toBeInTheDocument();
      expect(screen.getByText('GEN-002')).toBeInTheDocument();
    });

    // Clicking Call Next without selecting a department prompts cleanly
    fireEvent.click(screen.getByRole('button', { name: 'Call Next' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/select a specific department/i);

    // Select department and Call Next -> transitions GEN-001 to called
    fireEvent.change(screen.getByLabelText('Filter queue by department'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Call Next' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Start' })).toBeInTheDocument();
    });

    // Skip / No-Show works on called token
    fireEvent.click(screen.getByRole('button', { name: 'Skip / No-Show' }));
    await waitFor(() => {
      expect(screen.getAllByText('SKIPPED / NO-SHOW')).toHaveLength(2);
    });

    // Re-queue works on skipped token (GEN-002 -> waiting)
    const requeueButtons = screen.getAllByRole('button', { name: 'Re-queue' });
    fireEvent.click(requeueButtons[0]);
    await waitFor(() => {
      expect(screen.getAllByText('SKIPPED / NO-SHOW')).toHaveLength(1);
    });

    // Real-time Socket.IO event triggers silent queue refresh without page reload
    tokensState = [
      ...tokensState,
      {
        id: 12,
        departmentId: 1,
        tokenNumber: 'GEN-003',
        patientName: 'Live Patient',
        patientPhone: '9000000000',
        priority: 'emergency',
        status: 'waiting',
      },
    ];
    await act(async () => {
      activeMockSocket.trigger('queue:token_issued', { departmentId: 1 });
    });

    await waitFor(() => {
      expect(screen.getByText('GEN-003')).toBeInTheDocument();
    });
  });
});
