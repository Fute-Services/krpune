import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  Bell, BellRing, BellOff, LogOut, LoaderCircle, Lock, ExternalLink, CircleAlert,
  CircleCheck, Info, Send, Smartphone, MessageCircle,
} from 'lucide-react';
import {
  ApiError, clearToken, fetchNotifications, getToken, login, type TeamNotification,
} from './api';
import { disablePush, enablePush, getPushState, onPushMessage, testPush, type PushState } from './push';
import Dashboard from './Dashboard';

const POLL_MS = 30_000;
const SEEN_KEY = 'krc.team.lastSeen';

const readSeen = () => Number(localStorage.getItem(SEEN_KEY)) || 0;

function timeAgo(iso: string): string {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

const LEVEL_STYLE: Record<TeamNotification['level'], string> = {
  critical: 'border-red-500/50 bg-red-500/10',
  action: 'border-amber-400/40 bg-amber-400/[0.07]',
  info: 'border-white/10 bg-white/[0.04]',
};

const KIND_LABEL: Record<TeamNotification['kind'], string> = {
  opened: 'New',
  updated: 'Updated',
  reminder: 'Still not fixed',
  escalated: 'No response',
  overdue: 'Overdue',
  acknowledged: 'On it',
  resolved: 'Resolved',
  digest: 'Daily digest',
  test: 'Test',
};

function LevelIcon({ n }: { n: TeamNotification }) {
  if (n.kind === 'resolved' || n.kind === 'acknowledged') return <CircleCheck className="h-5 w-5 text-emerald-400 shrink-0" />;
  if (n.level === 'critical') return <CircleAlert className="h-5 w-5 text-red-400 shrink-0" />;
  if (n.level === 'action') return <BellRing className="h-5 w-5 text-amber-300 shrink-0" />;
  return <Info className="h-5 w-5 text-sky-300 shrink-0" />;
}

// ---------------------------------------------------------------------------

function PinScreen({ onDone }: { onDone: () => void }) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !pin) return;
    setBusy(true);
    setError(null);
    try {
      await login(pin);
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign in failed.');
      setPin('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center px-6">
      <form onSubmit={submit} className="w-full max-w-sm rounded-2xl border border-white/10 bg-white/[0.04] p-8">
        <div className="flex items-center gap-3 mb-6">
          <div className="h-10 w-10 rounded-xl bg-[#3b82f6]/20 flex items-center justify-center">
            <Lock className="h-5 w-5 text-[#90C7FF]" />
          </div>
          <div>
            <h1 className="text-lg font-semibold">Team alerts</h1>
            <p className="text-sm text-white/50">KRC Pune · Project Watch</p>
          </div>
        </div>
        <label htmlFor="pin" className="block text-sm text-white/70 mb-2">Team PIN</label>
        <input
          id="pin"
          type="password"
          inputMode="numeric"
          autoComplete="current-password"
          autoFocus
          value={pin}
          onChange={(e) => setPin(e.target.value)}
          className="w-full h-12 px-4 rounded-xl bg-white/[0.06] border border-white/15 text-white text-lg tracking-[0.4em] outline-none focus:border-[#3b82f6] focus:ring-2 focus:ring-[#3b82f6]/40"
        />
        {error && <p role="alert" className="mt-3 text-sm text-red-300">{error}</p>}
        <button
          type="submit"
          disabled={busy || !pin}
          className="mt-6 w-full h-12 rounded-xl bg-[#3b82f6] font-medium disabled:opacity-50 flex items-center justify-center gap-2"
        >
          {busy ? <LoaderCircle className="h-5 w-5 animate-spin" /> : 'Open alerts'}
        </button>
      </form>
    </div>
  );
}

// ---------------------------------------------------------------------------

function PushCard({ vapidKey }: { vapidKey: string | null }) {
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => { getPushState().then(setState).catch(() => setState('unsupported')); }, []);

  async function run(fn: () => Promise<PushState | boolean>, done?: string) {
    setBusy(true);
    setNote(null);
    try {
      const r = await fn();
      if (typeof r === 'string') setState(r);
      else setNote(r ? done ?? 'Done.' : 'It did not arrive. Check the browser notification settings.');
      if (done && typeof r === 'string') setNote(done);
    } catch (err) {
      setNote(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  }

  if (state === null) return null;

  let text: string;
  let action: ReactNode = null;
  const btn = 'h-10 px-4 rounded-xl text-sm font-medium flex items-center gap-2 disabled:opacity-50';

  if (state === 'needs-install') {
    text = 'On iPhone and iPad, tap Share → "Add to Home Screen", then open KRC Alerts from the Home Screen to turn on notifications.';
  } else if (state === 'unsupported') {
    text = 'This browser cannot receive push notifications. The list below still updates every 30 seconds.';
  } else if (state === 'denied') {
    text = 'Notifications are blocked for this site. Allow them in the browser settings, then reload.';
  } else if (!vapidKey) {
    text = 'Push is not set up on the server yet (VAPID keys are missing).';
  } else if (state === 'off') {
    text = 'Get an alert on this device the moment something breaks, even when this page is closed.';
    action = (
      <button disabled={busy} onClick={() => run(() => enablePush(vapidKey), 'Notifications are on for this device.')} className={`${btn} bg-[#3b82f6]`}>
        {busy ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <BellRing className="h-4 w-4" />} Turn on
      </button>
    );
  } else {
    text = 'This device gets push notifications.';
    action = (
      <div className="flex gap-2">
        <button disabled={busy} onClick={() => run(testPush, 'Test sent. It should appear in a few seconds.')} className={`${btn} bg-white/10`}>
          <Send className="h-4 w-4" /> Test
        </button>
        <button disabled={busy} onClick={() => run(disablePush, 'Notifications are off for this device.')} className={`${btn} bg-white/5 text-white/70`}>
          <BellOff className="h-4 w-4" /> Turn off
        </button>
      </div>
    );
  }

  return (
    <section className="rounded-2xl border border-white/10 bg-white/[0.04] p-4 flex flex-col sm:flex-row sm:items-center gap-3">
      <Smartphone className="h-5 w-5 text-[#90C7FF] shrink-0 hidden sm:block" />
      <div className="flex-1">
        <p className="text-sm text-white/80">{text}</p>
        {note && <p className="text-xs text-white/50 mt-1">{note}</p>}
      </div>
      {action}
    </section>
  );
}

// ---------------------------------------------------------------------------

function Item({ n, unread, highlight }: { n: TeamNotification; unread: boolean; highlight: boolean }) {
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (highlight) ref.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [highlight]);

  return (
    <li
      ref={ref}
      id={`n${n.id}`}
      className={`rounded-2xl border p-4 ${LEVEL_STYLE[n.kind === 'resolved' ? 'info' : n.level]} ${highlight ? 'ring-2 ring-[#3b82f6]' : ''}`}
    >
      <div className="flex gap-3">
        <LevelIcon n={n} />
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-white/50">
            <span className="uppercase tracking-wide">{KIND_LABEL[n.kind]}</span>
            <span>·</span>
            <time dateTime={n.created_at} title={new Date(n.created_at).toLocaleString('en-IN')}>{timeAgo(n.created_at)}</time>
            {unread && <span className="h-2 w-2 rounded-full bg-[#3b82f6]" aria-label="unread" />}
          </div>
          <h3 className="mt-1 font-medium leading-snug">{n.title}</h3>
          {n.body && <p className="mt-2 text-sm text-white/70 whitespace-pre-line break-words">{n.body}</p>}
          {n.url && (
            <a href={n.url} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1 text-sm text-[#90C7FF] hover:underline">
              Open on GitHub <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
        </div>
      </div>
    </li>
  );
}

function BellButton({ unread, items, onOpen }: { unread: number; items: TeamNotification[]; onOpen: () => void }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  return (
    <div ref={wrap} className="relative">
      <button
        onClick={() => { setOpen((o) => !o); onOpen(); }}
        className="relative h-10 w-10 rounded-xl bg-white/5 hover:bg-white/10 flex items-center justify-center"
        aria-label={unread ? `${unread} unread alerts` : 'Alerts'}
      >
        <Bell className="h-5 w-5" />
        {unread > 0 && (
          <span className="absolute -top-1 -right-1 min-w-5 h-5 px-1 rounded-full bg-red-500 text-[11px] font-semibold flex items-center justify-center">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>
      {open && (
        <div className="absolute right-0 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-2xl border border-white/10 bg-[#0a1a30] shadow-2xl z-20 overflow-hidden">
          <p className="px-4 py-3 text-xs uppercase tracking-wide text-white/50 border-b border-white/10">Latest</p>
          <ul className="max-h-96 overflow-y-auto">
            {items.slice(0, 8).map((n) => (
              <li key={n.id}>
                <a href={`#n${n.id}`} onClick={() => setOpen(false)} className="flex gap-3 px-4 py-3 hover:bg-white/5">
                  <LevelIcon n={n} />
                  <span className="min-w-0">
                    <span className="block text-sm truncate">{n.title}</span>
                    <span className="block text-xs text-white/50">{KIND_LABEL[n.kind]} · {timeAgo(n.created_at)}</span>
                  </span>
                </a>
              </li>
            ))}
            {!items.length && <li className="px-4 py-6 text-sm text-white/50">No alerts yet.</li>}
          </ul>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------

function Alerts({ onSignOut }: { onSignOut: () => void }) {
  const [items, setItems] = useState<TeamNotification[]>([]);
  const [vapidKey, setVapidKey] = useState<string | null>(null);
  const [whatsapp, setWhatsapp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(true);
  const [seen, setSeen] = useState(readSeen);
  const [filter, setFilter] = useState<'all' | 'critical'>('all');
  const [hash, setHash] = useState(() => location.hash);
  // The dashboard first; a link from a push notification (#n123) opens the feed.
  const [tab, setTab] = useState<'dashboard' | 'feed'>(() => (/^#n\d+$/.test(location.hash) ? 'feed' : 'dashboard'));

  const refresh = useCallback(async () => {
    try {
      const r = await fetchNotifications();
      setItems((old) => {
        // Keep the older pages already loaded with "Show older".
        const fresh = new Set(r.items.map((n) => n.id));
        return [...r.items, ...old.filter((n) => !fresh.has(n.id) && n.id < (r.items[r.items.length - 1]?.id ?? 0))];
      });
      setVapidKey(r.vapidPublicKey);
      setWhatsapp(r.whatsapp);
      setMore((m) => m && r.items.length >= 50);
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return onSignOut();
      setError(err instanceof Error ? err.message : 'Could not load alerts.');
    } finally {
      setLoading(false);
    }
  }, [onSignOut]);

  useEffect(() => {
    refresh();
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') refresh(); }, POLL_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    const onHash = () => { setHash(location.hash); if (/^#n\d+$/.test(location.hash)) setTab('feed'); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('hashchange', onHash);
    const stop = onPushMessage(refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('hashchange', onHash);
      stop();
    };
  }, [refresh]);

  const unread = items.filter((n) => n.id > seen && n.kind !== 'test').length;

  useEffect(() => {
    document.title = unread ? `(${unread}) Project Watch — team` : 'Project Watch — team';
    const nav = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    if (unread) nav.setAppBadge?.(unread).catch(() => {});
    else nav.clearAppBadge?.().catch(() => {});
  }, [unread]);

  function markRead() {
    const top = items[0]?.id ?? 0;
    if (top > seen) {
      localStorage.setItem(SEEN_KEY, String(top));
      setSeen(top);
    }
  }

  async function loadOlder() {
    const last = items[items.length - 1]?.id;
    if (!last) return;
    const r = await fetchNotifications(last).catch(() => null);
    if (!r) return;
    setItems((old) => [...old, ...r.items]);
    setMore(r.items.length >= 50);
  }

  const shown = filter === 'critical' ? items.filter((n) => n.level === 'critical') : items;
  const highlightId = Number(/^#n(\d+)$/.exec(hash)?.[1]) || null;

  return (
    <div className="mx-auto max-w-4xl px-4 pb-16" style={{ paddingTop: 'max(1rem, env(safe-area-inset-top))' }}>
      <header className="flex items-center gap-3 py-4">
        <img src="/logo.png" alt="" className="h-9 w-9 object-contain" />
        <div className="flex-1">
          <h1 className="font-semibold leading-tight">Project Watch</h1>
          <p className="text-xs text-white/50">FUTÉ projects · team dashboard</p>
        </div>
        <BellButton unread={unread} items={items} onOpen={markRead} />
        <button onClick={onSignOut} className="h-10 w-10 rounded-xl bg-white/5 hover:bg-white/10 flex items-center justify-center" aria-label="Sign out">
          <LogOut className="h-5 w-5" />
        </button>
      </header>

      <nav className="flex gap-1 p-1 rounded-xl bg-white/5 w-fit" aria-label="View">
        {(['dashboard', 'feed'] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            aria-current={tab === t ? 'page' : undefined}
            className={`h-9 px-4 rounded-lg text-sm font-medium ${tab === t ? 'bg-white text-[#05101f]' : 'text-white/70 hover:text-white'}`}
          >
            {t === 'dashboard' ? 'Dashboard' : `Alerts feed${unread ? ` (${unread})` : ''}`}
          </button>
        ))}
      </nav>

      {tab === 'dashboard' ? <Dashboard onSignOut={onSignOut} /> : <>
      <div className="mt-4"><PushCard vapidKey={vapidKey} /></div>

      <p className="mt-3 flex items-center gap-2 text-xs text-white/50">
        <MessageCircle className="h-3.5 w-3.5" />
        WhatsApp alerts: {whatsapp ? 'on (sent to the numbers set on the server)' : 'not set up yet'}
      </p>

      <div className="mt-6 mb-3 flex items-center gap-2">
        {(['all', 'critical'] as const).map((f) => (
          <button
            key={f}
            onClick={() => setFilter(f)}
            className={`h-8 px-3 rounded-full text-sm ${filter === f ? 'bg-white text-[#05101f]' : 'bg-white/5 text-white/70'}`}
          >
            {f === 'all' ? 'All' : 'Critical'}
          </button>
        ))}
        {unread > 0 && (
          <button onClick={markRead} className="ml-auto text-sm text-[#90C7FF] hover:underline">Mark all read</button>
        )}
      </div>

      {error && <p role="alert" className="mb-3 rounded-xl bg-red-500/10 border border-red-500/30 p-3 text-sm text-red-200">{error}</p>}
      {loading ? (
        <div className="py-16 flex justify-center"><LoaderCircle className="h-6 w-6 animate-spin text-white/50" /></div>
      ) : shown.length ? (
        <ul className="space-y-3">
          {shown.map((n) => <Item key={n.id} n={n} unread={n.id > seen} highlight={n.id === highlightId} />)}
        </ul>
      ) : (
        <p className="py-16 text-center text-white/50">{filter === 'critical' ? 'No critical alerts.' : 'No alerts yet. All quiet.'}</p>
      )}
      {more && items.length >= 50 && filter === 'all' && (
        <button onClick={loadOlder} className="mt-4 w-full h-10 rounded-xl bg-white/5 text-sm text-white/70">Show older</button>
      )}
      </>}
    </div>
  );
}

export default function TeamApp() {
  const [signedIn, setSignedIn] = useState(() => getToken() !== null);
  const signOut = useCallback(() => { clearToken(); setSignedIn(false); }, []);
  return signedIn ? <Alerts onSignOut={signOut} /> : <PinScreen onDone={() => setSignedIn(true)} />;
}
