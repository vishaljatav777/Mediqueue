import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { PublicQueuePage } from '../src/pages/PublicQueuePage.jsx';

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
    connect: vi.fn(() => {
      handlers.get('connect')?.forEach((cb) => cb());
    }),
    disconnect: vi.fn(() => {
      handlers.get('disconnect')?.forEach((cb) => cb());
    }),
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

describe('PublicQueuePage', () => {
  it('loads queue board, filters by department, tracks token position, and handles Socket.IO updates', async () => {
    activeMockSocket = createMockSocket();
    let queueTokens = [
      { id: 1, departmentId: 1, departmentName: 'General Medicine', tokenNumber: 'GEN-001', priority: 'normal', status: 'called' },
      { id: 2, departmentId: 1, departmentName: 'General Medicine', tokenNumber: 'GEN-002', priority: 'priority', status: 'waiting' },
      { id: 3, departmentId: 2, departmentName: 'Cardiology', tokenNumber: 'CARD-001', priority: 'normal', status: 'waiting' },
    ];

    global.fetch = vi.fn((url) => {
      const target = String(url);
      if (target.endsWith('/health')) {
        return mockJsonResponse({ status: 'ok' });
      }
      if (target.endsWith('/departments')) {
        return mockJsonResponse({
          departments: [
            { id: 1, code: 'GEN', name: 'General Medicine', isActive: true },
            { id: 2, code: 'CARD', name: 'Cardiology', isActive: true },
          ],
        });
      }
      if (target.includes('/queues/public?departmentId=2')) {
        return mockJsonResponse({
          queueDate: '2026-12-11',
          tokens: queueTokens.filter((t) => t.departmentId === 2),
        });
      }
      if (target.endsWith('/queues/public')) {
        return mockJsonResponse({ queueDate: '2026-12-11', tokens: queueTokens });
      }
      if (target.includes('/tokens/track?tokenNumber=GEN-002')) {
        return mockJsonResponse({
          token: { id: 2, tokenNumber: 'GEN-002', departmentName: 'General Medicine', status: 'waiting' },
          aheadCount: 1,
        });
      }
      return mockJsonResponse({ error: { message: 'Not found', code: 'NOT_FOUND' } }, 404);
    });

    render(
      <MemoryRouter>
        <PublicQueuePage />
      </MemoryRouter>
    );

    expect(screen.getByText('Loading active tokens...')).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText('GEN-001')).toBeInTheDocument();
      expect(screen.getByText('GEN-002')).toBeInTheDocument();
      expect(screen.getByText('CARD-001')).toBeInTheDocument();
    });
    expect(screen.getByText('API: online')).toBeInTheDocument();
    expect(screen.getByText('Live: connected')).toBeInTheDocument();

    // Token tracker displays position ahead
    fireEvent.change(screen.getByPlaceholderText('Enter token (e.g. GEN-001)'), {
      target: { value: 'gen-002' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Check Status/i }));

    await waitFor(() => {
      expect(screen.getByText(/1 ahead/i)).toBeInTheDocument();
    });

    // Department filtering
    fireEvent.change(screen.getByLabelText('Filter by department'), { target: { value: '2' } });
    await waitFor(() => {
      expect(screen.queryByText('GEN-001')).not.toBeInTheDocument();
      expect(screen.getByText('CARD-001')).toBeInTheDocument();
    });

    // Real-time Socket.IO event adds CARD-002 without refreshing
    queueTokens = [
      ...queueTokens,
      { id: 4, departmentId: 2, departmentName: 'Cardiology', tokenNumber: 'CARD-002', priority: 'emergency', status: 'waiting' },
    ];
    await act(async () => {
      activeMockSocket.trigger('queue:token_issued', { departmentId: 2 });
    });

    await waitFor(() => {
      expect(screen.getByText('CARD-002')).toBeInTheDocument();
    });
  });

  it('surfaces API errors cleanly and enforces token input validation', async () => {
    activeMockSocket = createMockSocket();
    global.fetch = vi.fn((url) => {
      if (String(url).endsWith('/queues/public')) {
        return mockJsonResponse({ error: { message: 'Database unavailable' } }, 503);
      }
      if (String(url).endsWith('/health')) {
        return Promise.reject(new Error('offline'));
      }
      return mockJsonResponse({ departments: [] });
    });

    render(
      <MemoryRouter>
        <PublicQueuePage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Database unavailable');
      expect(screen.getByText('API: offline')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Check Status/i }));
    expect(screen.getByText(/Please enter a token number/i)).toBeInTheDocument();
  });
});
