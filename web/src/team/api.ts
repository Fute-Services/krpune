/**
 * Calls to the team notifications server (api/ at the repo root).
 *
 * The token comes from POST /api/team/login with the team PIN and lasts 30
 * days. Nothing secret is in this bundle: the PIN is checked on the server.
 */

export interface TeamNotification {
  id: number;
  key: string;
  kind: 'opened' | 'updated' | 'reminder' | 'escalated' | 'overdue' | 'acknowledged' | 'resolved' | 'digest' | 'test';
  level: 'critical' | 'action' | 'info';
  title: string;
  body: string;
  url: string | null;
  project?: string;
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

// ---- dashboard --------------------------------------------------------------

export interface WatchIssue {
  project: string;
  number: number;
  key: string;
  url: string | null;
  title: string;
  level: 'critical' | 'action' | 'info';
  check: string;
  owner: string;
  assignees: string[];
  action: string;
  impact: string;
  what: string;
  openedAt: string;
  resolveBy: string | null;
  resolvedAt: string | null;
  ackBy: string | null;
  ackAt: string | null;
  ackSource: string | null;
  escalated: boolean;
  reminders: number;
  lastReminderAt: string | null;
  drill: boolean;
  status: 'pending' | 'overdue' | 'resolved';
  acknowledged?: boolean;
  late: boolean;
}

export interface WatchMilestone {
  project: string;
  number: number;
  title: string;
  due: string;
  url: string | null;
  open: number;
  work: number;
  daysLeft: number;
  slack: number;
  status: 'done' | 'ok' | 'risk' | 'slip' | 'overdue';
}

export interface WatchProject {
  project: string;
  repo: string;
  siteUrl: string;
  lastRunAt: string;
  trigger: string;
  runs24h: number;
  checks: { name: string; ran: boolean; findings: number; reason: string | null }[];
  milestonesConfigured: number;
}

export interface Dashboard {
  now: string;
  issues: WatchIssue[];
  milestones: WatchMilestone[];
  projects: WatchProject[];
}

export function fetchDashboard(): Promise<Dashboard> {
  return call('/api/team/issues');
}

export function acknowledgeIssue(project: string, number: number, by: string): Promise<{ ok: boolean }> {
  return call('/api/team/issues', { method: 'POST', body: JSON.stringify({ action: 'ack', project, number, by }) });
}
