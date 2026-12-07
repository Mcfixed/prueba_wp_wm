const API_BASE = '/api/v1';

import { useUIStore } from '../stores/uiStore';

let accessToken: string | null = localStorage.getItem('accessToken');

export function setAccessToken(token: string | null) {
  accessToken = token;
  if (token) {
    localStorage.setItem('accessToken', token);
  } else {
    localStorage.removeItem('accessToken');
  }
}

export function getAccessToken(): string | null {
  return accessToken;
}

async function request<T>(
  endpoint: string,
  options: RequestInit = {}
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string>),
  };

  if (accessToken) {
    headers['Authorization'] = `Bearer ${accessToken}`;
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${endpoint}`, {
      ...options,
      headers,
    });
  } catch {
    // The backend did not answer at all (network error / process down).
    useUIStore.getState().setConnection('offline', 'Backend no disponible. Reintentando…');
    throw new ApiError('No se pudo conectar con el servidor', 0);
  }

  // The backend answered (even with an error status) → it is reachable.
  useUIStore.getState().setConnection('online');

  if (response.status === 401) {
    // Try refresh token (single-flight: concurrent 401s share one refresh).
    const refreshed = await refreshTokens();
    if (refreshed) {
      headers['Authorization'] = `Bearer ${accessToken}`;
      const retryResponse = await fetch(`${API_BASE}${endpoint}`, {
        ...options,
        headers,
      });
      if (!retryResponse.ok) {
        throw new ApiError('Request failed', retryResponse.status);
      }
      return retryResponse.json();
    }
    // Redirect to login
    setAccessToken(null);
    window.location.href = '/login';
    throw new ApiError('Unauthorized', 401);
  }

  if (!response.ok) {
    const error = await response.json().catch(() => ({ error: { message: 'Request failed' } }));
    throw new ApiError(error.error?.message || 'Request failed', response.status);
  }

  return response.json();
}

// ── Token refresh (single-flight) ──
// Only one refresh runs at a time. Concurrent 401s (multiple tabs, React
// StrictMode double-effects) would otherwise race and rotate/invalidate the
// refresh token, forcing an unwanted logout.
let refreshInFlight: Promise<boolean> | null = null;

async function refreshTokens(): Promise<boolean> {
  if (!refreshInFlight) {
    refreshInFlight = doRefresh().finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

async function doRefresh(): Promise<boolean> {
  const refreshToken = localStorage.getItem('refreshToken');
  if (!refreshToken) return false;

  try {
    const response = await fetch(`${API_BASE}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
    });

    if (!response.ok) return false;

    const data = await response.json();
    setAccessToken(data.accessToken);
    localStorage.setItem('refreshToken', data.refreshToken);
    return true;
  } catch {
    return false;
  }
}

export class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
    this.name = 'ApiError';
  }
}

// ── Auth ──
export const authApi = {
  login: (email: string, password: string) =>
    request<{ accessToken: string; refreshToken: string; user: any }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),
  logout: (refreshToken: string) =>
    request('/auth/logout', {
      method: 'POST',
      body: JSON.stringify({ refreshToken }),
    }),
  me: () => request<any>('/auth/me'),
  // Restore a previous session from the stored refresh token (single-flight).
  silentLogin: () => refreshTokens(),
};

// ── Sessions ──
export const sessionApi = {
  list: (page = 1, limit = 20) =>
    request<{ data: any[]; total: number; page: number; limit: number; totalPages: number }>(
      `/sessions?page=${page}&limit=${limit}`
    ),
  get: (id: string) => request<any>(`/sessions/${id}`),
  create: (data: { name: string; description?: string }) =>
    request<any>('/sessions', { method: 'POST', body: JSON.stringify(data) }),
  update: (id: string, data: { name?: string; description?: string }) =>
    request<any>(`/sessions/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  delete: (id: string) => request(`/sessions/${id}`, { method: 'DELETE' }),
  connect: (id: string) =>
    request<{ qrCode: string }>(`/sessions/${id}/connect`, { method: 'POST' }),
  disconnect: (id: string) =>
    request(`/sessions/${id}/disconnect`, { method: 'POST' }),
  restart: (id: string) =>
    request(`/sessions/${id}/restart`, { method: 'POST' }),
  logs: (id: string, page = 1, limit = 50) =>
    request<any>(`/sessions/${id}/logs?page=${page}&limit=${limit}`),
  qr: (id: string) => request<{ qrCode: string | null }>(`/sessions/${id}/qr`),
};

// ── Mensajes (outbox / historial) ──
export interface OutboxMessage {
  id: string;
  sessionId: string;
  session?: { id: string; name: string } | null;
  to: string;
  text: string;
  type: string | null;
  status: 'PENDING' | 'PROCESSING' | 'SENT' | 'FAILED';
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  waMessageId: string | null;
  createdAt: string;
  sentAt: string | null;
  deliveredAt: string | null;
}

export interface MessageListResponse {
  data: OutboxMessage[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface MessageStats {
  total: number;
  pending: number;
  processing: number;
  sent: number;
  failed: number;
  delivered: number;
}

export const messageApi = {
  list: (params?: Record<string, string | number>) => {
    const query = params
      ? '?' + new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString()
      : '';
    return request<MessageListResponse>(`/messages${query}`);
  },
  stats: () => request<MessageStats>('/messages/stats'),
  status: (id: string) => request<OutboxMessage>(`/messages/outbox/${id}`),
};

// ── Alerts ──
export const alertApi = {
  list: () => request<any[]>('/alerts'),
  create: (data: { sessionId: string; events: string[]; channels: string[]; recipientIds?: string[] }) =>
    request<any>('/alerts', { method: 'POST', body: JSON.stringify(data) }),
  update: (id: string, data: any) =>
    request<any>(`/alerts/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  delete: (id: string) => request(`/alerts/${id}`, { method: 'DELETE' }),
  history: (page = 1, limit = 20) =>
    request<any>(`/alerts/history?page=${page}&limit=${limit}`),
};

// ── Webhooks ──
export const webhookApi = {
  list: () => request<any[]>('/webhooks/config'),
  create: (data: any) =>
    request<any>('/webhooks/config', { method: 'POST', body: JSON.stringify(data) }),
  update: (id: string, data: any) =>
    request<any>(`/webhooks/config/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  delete: (id: string) => request(`/webhooks/config/${id}`, { method: 'DELETE' }),
};

// ── Email ──
// ── Email (destinatarios de avisos) ──
export interface RecipientNotification {
  ruleId: string;
  sessionId: string | null;
  sessionName: string;
  events: string[];
  /** true = la regla no tiene destinatarios asignados; se envía a todos los activos. */
  fallback?: boolean;
}

export interface EmailRecipient {
  id: string;
  email: string;
  enabled: boolean;
  createdAt?: string;
  notifications: RecipientNotification[];
}

export const emailApi = {
  sender: () => request<{ sender: string; configured: boolean }>('/email/sender'),
  recipients: () => request<EmailRecipient[]>('/email/recipients'),
  addRecipient: (email: string) =>
    request<EmailRecipient>('/email/recipients', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),
  setRecipientEnabled: (id: string, enabled: boolean) =>
    request<any>(`/email/recipients/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled }),
    }),
  deleteRecipient: (id: string) => request(`/email/recipients/${id}`, { method: 'DELETE' }),
  sendTest: (to?: string) =>
    request<{ success: boolean; to: string[]; sender: string }>('/email/test', {
      method: 'POST',
      body: JSON.stringify({ to }),
    }),
};

// ── Logs ──
export const logApi = {
  list: (params?: Record<string, string | number>) => {
    const query = params
      ? '?' + new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString()
      : '';
    return request<any>(`/logs${query}`);
  },
};

// ── Dashboard ──
export const dashboardApi = {
  stats: () => request<any>('/dashboard/stats'),
};
