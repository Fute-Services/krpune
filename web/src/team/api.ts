/**
 * Calls to the team notifications server (api/ at the repo root).
 *
 * The token comes from POST /api/team/login with the team PIN and lasts 30
 * days. Nothing secret is in this bundle: the PIN is checked on the server.
 */

export interface TeamNotification {
  id: number;
  key: string;
  kind: 'opened' | 'updated' | 'reminder' | 'escalated' | 'resolved' | 'digest' | 'test';
  level: 'critical' | 'action' | 'info';
  title: string;
  body: string;
  url: string | null;
  created_at: string;
}

export interface NotificationsResponse {
  items: TeamNotification[];
  vapidPublicKey: string | null;
  whatsapp: boolean;
}

const TOKEN_KEY = 'krc.team.token';

export function getToken(): string | null {
  try {
    const raw = localStorage.getItem(TOKEN_KEY);
    if (!raw) return null;
    const { token, expiresAt } = JSON.parse(raw) as { token: string; expiresAt: string };
    return Date.parse(expiresAt) > Date.now() ? token : null;
  } catch {
    return null;
  }
}

export function clearToken(): void {
  try { localStorage.removeItem(TOKEN_KEY); } catch { /* storage unavailable */ }
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getToken();
  const res = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init.headers,
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) clearToken();
    throw new ApiError(res.status, (body as { error?: string }).error ?? `Request failed (${res.status})`);
  }
  return body as T;
}

export async function login(pin: string): Promise<void> {
  const r = await call<{ token: string; expiresAt: string }>('/api/team/login', {
    method: 'POST',
    body: JSON.stringify({ pin }),
  });
  try { localStorage.setItem(TOKEN_KEY, JSON.stringify(r)); } catch { /* storage unavailable */ }
}

export function fetchNotifications(before?: number): Promise<NotificationsResponse> {
  return call(`/api/team/notifications${before ? `?before=${before}` : ''}`);
}

export function pushAction(body: Record<string, unknown>): Promise<{ ok: boolean }> {
  return call('/api/team/push', { method: 'POST', body: JSON.stringify(body) });
}
