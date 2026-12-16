/**
 * The management view: what is pending, what is overdue, what was resolved,
 * who owns each item, what they must do, by when, and what it costs the
 * delivery date. Plus the committed milestones and whether the watcher
 * itself is running. One screen, for every project that reports here.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  CircleAlert, CircleCheck, Clock, ExternalLink, Flag, Hand, LoaderCircle, ShieldAlert, Timer, UserRound,
  Activity, CalendarClock, TriangleAlert,
} from 'lucide-react';
import {
  ApiError, acknowledgeIssue, fetchDashboard, type Dashboard as Data, type WatchIssue, type WatchMilestone, type WatchProject,
} from './api';

const POLL_MS = 60_000;
const NAME_KEY = 'krc.team.name';
type Filter = 'open' | 'overdue' | 'unacked' | 'resolved';

function when(iso: string): string {
  return new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
}

/** "in 3 h", "2 days late". */
function relative(iso: string, nowMs: number): string {
  const diff = Date.parse(iso) - nowMs;
  const abs = Math.abs(diff) / 60000;
  const text = abs < 60 ? `${Math.max(1, Math.round(abs))} min` : abs < 48 * 60 ? `${Math.round(abs / 60)} h` : `${Math.round(abs / 1440)} days`;
  return diff >= 0 ? `in ${text}` : `${text} late`;
}

function ago(iso: string, nowMs: number): string {
  const min = Math.max(0, (nowMs - Date.parse(iso)) / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${Math.round(min)} min ago`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h ago`;
  return `${Math.round(min / 1440)} days ago`;
}

// Status is never colour alone: every chip has an icon and a word.
function StatusChip({ i }: { i: WatchIssue }) {
  const base = 'inline-flex items-center gap-1 h-6 px-2 rounded-full text-xs font-medium border';
  if (i.status === 'resolved') {
    return <span className={`${base} border-emerald-400/40 bg-emerald-400/10 text-emerald-200`}><CircleCheck className="h-3.5 w-3.5" />Resolved{i.late ? ' (late)' : ''}</span>;
  }
  if (i.status === 'overdue') {
    return <span className={`${base} border-red-400/50 bg-red-500/15 text-red-200`}><TriangleAlert className="h-3.5 w-3.5" />Overdue</span>;
  }
  return <span className={`${base} border-amber-300/40 bg-amber-300/10 text-amber-100`}><Clock className="h-3.5 w-3.5" />Pending</span>;
}

function LevelChip({ i }: { i: WatchIssue }) {
  const base = 'inline-flex items-center gap-1 h-6 px-2 rounded-full text-xs border';
  if (i.drill) return <span className={`${base} border-yellow-300/40 text-yellow-100`}>Drill</span>;
  return i.level === 'critical'
    ? <span className={`${base} border-red-400/40 text-red-100`}><CircleAlert className="h-3.5 w-3.5" />Critical</span>
    : <span className={`${base} border-white/15 text-white/70`}>Action needed</span>;
}

function Tile({ label, value, hint, icon, active, onClick, tone }: {
  label: string; value: number; hint: string; icon: ReactNode; active: boolean; onClick: () => void;
  tone: 'neutral' | 'bad' | 'warn' | 'good';
}) {
  const ring = { neutral: 'border-white/10', bad: 'border-red-400/40', warn: 'border-amber-300/40', good: 'border-emerald-400/30' }[tone];
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      className={`text-left rounded-2xl border ${ring} bg-white/[0.04] p-4 hover:bg-white/[0.07] ${active ? 'ring-2 ring-[#3b82f6]' : ''}`}
    >
      <span className="flex items-center gap-2 text-xs uppercase tracking-wide text-white/60">{icon}{label}</span>
      <span className="block mt-2 text-3xl font-semibold tabular-nums">{value}</span>
      <span className="block mt-1 text-xs text-white/50">{hint}</span>
    </button>
  );
}

function Health({ p, nowMs }: { p: WatchProject; nowMs: number }) {
  const stale = (nowMs - Date.parse(p.lastRunAt)) / 60000;
  const tone = stale > 60 ? 'text-red-200 border-red-400/40 bg-red-500/10' : stale > 20 ? 'text-amber-100 border-amber-300/40 bg-amber-300/10' : 'text-emerald-100 border-emerald-400/30 bg-emerald-400/10';
  const failed = p.checks.filter((c) => !c.ran && c.name !== 'drill' && c.name !== 'keys');
  return (
    <div className={`rounded-xl border px-3 py-2 text-xs ${tone}`}>
      <span className="inline-flex items-center gap-1.5 font-medium"><Activity className="h-3.5 w-3.5" />{p.project}: watcher last ran {ago(p.lastRunAt, nowMs)}</span>
      <span className="text-white/60"> · {p.runs24h} runs in 24 h (288 expected at every 5 min)</span>
      {stale > 20 && <span className="block mt-1">Checks are not running on time, so a new problem can go unnoticed for hours.</span>}
      {failed.length > 0 && <span className="block mt-1 text-white/70">Could not run: {failed.map((c) => c.name).join(', ')}</span>}
    </div>
  );
}

function MilestoneRow({ m }: { m: WatchMilestone }) {
  const label = {
    done: 'No open tasks', ok: `On track · ${m.slack} spare day${m.slack === 1 ? '' : 's'}`,
    risk: `At risk · ${m.slack} spare day${m.slack === 1 ? '' : 's'}`, slip: `Will be late by ${-m.slack} working day${m.slack === -1 ? '' : 's'}`,
    overdue: `Overdue by ${-m.daysLeft} working day${m.daysLeft === -1 ? '' : 's'}`,
  }[m.status];
  const tone = m.status === 'done' || m.status === 'ok' ? 'text-emerald-200' : m.status === 'risk' ? 'text-amber-100' : 'text-red-200';
  const Icon = m.status === 'done' || m.status === 'ok' ? CircleCheck : TriangleAlert;
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5 border-b border-white/5 last:border-0 text-sm">
      <span className="font-medium flex-1 min-w-40">{m.url ? <a href={m.url} target="_blank" rel="noreferrer" className="hover:underline">{m.title}</a> : m.title}</span>
      <span className="text-white/60 tabular-nums">Due {new Date(`${m.due}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}</span>
      <span className="text-white/60 tabular-nums">{m.open} task{m.open === 1 ? '' : 's'} open</span>
      <span className={`inline-flex items-center gap-1 ${tone}`}><Icon className="h-4 w-4" />{label}</span>
    </li>
  );
}

function IssueCard({ i, nowMs, showProject, onAck }: {
  i: WatchIssue; nowMs: number; showProject: boolean; onAck: (i: WatchIssue) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const field = 'grid grid-cols-[7.5rem_1fr] gap-2 text-sm';
  return (
    <li className={`rounded-2xl border p-4 ${i.status === 'overdue' ? 'border-red-400/40 bg-red-500/[0.06]' : 'border-white/10 bg-white/[0.04]'}`}>
      <div className="flex flex-wrap items-center gap-2">
        <StatusChip i={i} />
        <LevelChip i={i} />
        {showProject && <span className="text-xs text-white/50">{i.project}</span>}
        <span className="ml-auto text-xs text-white/50">#{i.number} · opened {when(i.openedAt)}</span>
      </div>
      <h3 className="mt-2 font-medium leading-snug">{i.title}</h3>
      {i.what && <p className="mt-1 text-sm text-white/60">{i.what}</p>}
      <dl className="mt-3 space-y-1.5">
        <div className={field}><dt className="text-white/50 flex items-center gap-1.5"><UserRound className="h-3.5 w-3.5" />Owner</dt><dd>{i.owner || '—'}</dd></div>
        <div className={field}><dt className="text-white/50 flex items-center gap-1.5"><Hand className="h-3.5 w-3.5" />Action</dt><dd>{i.action || '—'}</dd></div>
        <div className={field}>
          <dt className="text-white/50 flex items-center gap-1.5"><Timer className="h-3.5 w-3.5" />Resolve by</dt>
          <dd className="tabular-nums">
            {i.resolveBy ? <>{when(i.resolveBy)} <span className={i.status === 'overdue' ? 'text-red-200' : 'text-white/50'}>({i.status === 'resolved' && i.resolvedAt ? `resolved ${when(i.resolvedAt)}` : relative(i.resolveBy, nowMs)})</span></> : '—'}
          </dd>
        </div>
        <div className={field}><dt className="text-white/50 flex items-center gap-1.5"><CalendarClock className="h-3.5 w-3.5" />Delivery impact</dt><dd>{i.impact || '—'}</dd></div>
      </dl>
      <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-white/60">
        {i.ackBy
          ? <span className="inline-flex items-center gap-1 text-emerald-200"><CircleCheck className="h-3.5 w-3.5" />{i.ackBy} is on it{i.ackAt ? ` (since ${when(i.ackAt)})` : ''}</span>
          : i.status !== 'resolved' && <span className="inline-flex items-center gap-1 text-amber-100"><Clock className="h-3.5 w-3.5" />Not acknowledged</span>}
        {i.reminders > 0 && <span>{i.reminders} reminder{i.reminders === 1 ? '' : 's'} sent</span>}
        {i.escalated && <span className="inline-flex items-center gap-1"><ShieldAlert className="h-3.5 w-3.5" />Sent to the lead</span>}
        <span className="ml-auto flex items-center gap-3">
          {!i.ackBy && i.status !== 'resolved' && (
            <button
              disabled={busy}
              onClick={async () => { setBusy(true); setErr(null); try { await onAck(i); } catch (e) { setErr(e instanceof Error ? e.message : 'Failed.'); } finally { setBusy(false); } }}
              className="h-8 px-3 rounded-lg bg-[#3b82f6] text-white text-sm font-medium disabled:opacity-50 inline-flex items-center gap-1.5"
            >
              {busy ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Hand className="h-4 w-4" />} I am on it
            </button>
          )}
          {i.url && <a href={i.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[#90C7FF] hover:underline">GitHub <ExternalLink className="h-3.5 w-3.5" /></a>}
        </span>
      </div>
      {err && <p role="alert" className="mt-2 text-xs text-red-200">{err}</p>}
    </li>
  );
}

export default function Dashboard({ onSignOut }: { onSignOut: () => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('open');
  const [project, setProject] = useState<string>('all');
  const [nowMs, setNowMs] = useState(() => Date.now());

  const refresh = useCallback(async () => {
    try {
      setData(await fetchDashboard());
      setNowMs(Date.now());
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return onSignOut();
      setError(err instanceof Error ? err.message : 'Could not load the dashboard.');
    }
  }, [onSignOut]);

  useEffect(() => {
    refresh();
    const t = window.setInterval(() => { if (document.visibilityState === 'visible') refresh(); }, POLL_MS);
    return () => window.clearInterval(t);
  }, [refresh]);

  const projects = useMemo(() => [...new Set([...(data?.projects ?? []).map((p) => p.project), ...(data?.issues ?? []).map((i) => i.project)])].sort(), [data]);
  const inProject = <T extends { project: string }>(rows: T[]) => (project === 'all' ? rows : rows.filter((r) => r.project === project));
  const issues = inProject(data?.issues ?? []);
  const open = issues.filter((i) => i.status !== 'resolved');
  const counts = {
    open: open.length,
    overdue: open.filter((i) => i.status === 'overdue').length,
    unacked: open.filter((i) => !i.ackBy).length,
    resolved: issues.filter((i) => i.status === 'resolved').length,
  };
  const shown = {
    open, overdue: open.filter((i) => i.status === 'overdue'),
    unacked: open.filter((i) => !i.ackBy), resolved: issues.filter((i) => i.status === 'resolved'),
  }[filter];
  const milestones = inProject(data?.milestones ?? []);
  const health = inProject(data?.projects ?? []);
  const noDates = health.some((p) => p.milestonesConfigured === 0) && !milestones.length;

  async function ack(i: WatchIssue) {
    let name = localStorage.getItem(NAME_KEY) ?? '';
    if (!name) {
      name = (window.prompt('Your name, so the team knows who is on it:') ?? '').trim();
      if (!name) return;
      localStorage.setItem(NAME_KEY, name);
    }
    await acknowledgeIssue(i.project, i.number, name);
    await refresh();
  }

  if (!data) {
    return error
      ? <p role="alert" className="mt-6 rounded-xl bg-red-500/10 border border-red-500/30 p-3 text-sm text-red-200">{error}</p>
      : <div className="py-16 flex justify-center"><LoaderCircle className="h-6 w-6 animate-spin text-white/50" /></div>;
  }

  return (
    <div className="mt-4 space-y-5">
      {projects.length > 1 && (
        <div className="flex flex-wrap gap-2">
          {['all', ...projects].map((p) => (
            <button key={p} onClick={() => setProject(p)} className={`h-8 px-3 rounded-full text-sm ${project === p ? 'bg-white text-[#05101f]' : 'bg-white/5 text-white/70'}`}>
              {p === 'all' ? 'All projects' : p}
            </button>
          ))}
        </div>
      )}

      <div className="space-y-2">
        {health.map((p) => <Health key={p.project} p={p} nowMs={nowMs} />)}
        {!health.length && <p className="text-sm text-white/60">No watcher has reported here yet.</p>}
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <Tile label="Open" value={counts.open} hint="pending and overdue" icon={<Clock className="h-3.5 w-3.5" />} active={filter === 'open'} onClick={() => setFilter('open')} tone="neutral" />
        <Tile label="Overdue" value={counts.overdue} hint="past resolve-by" icon={<TriangleAlert className="h-3.5 w-3.5" />} active={filter === 'overdue'} onClick={() => setFilter('overdue')} tone={counts.overdue ? 'bad' : 'neutral'} />
        <Tile label="No owner response" value={counts.unacked} hint="not acknowledged" icon={<Hand className="h-3.5 w-3.5" />} active={filter === 'unacked'} onClick={() => setFilter('unacked')} tone={counts.unacked ? 'warn' : 'neutral'} />
        <Tile label="Resolved" value={counts.resolved} hint="last 30 days" icon={<CircleCheck className="h-3.5 w-3.5" />} active={filter === 'resolved'} onClick={() => setFilter('resolved')} tone="good" />
      </div>

      <section className="rounded-2xl border border-white/10 bg-white/[0.04] p-4">
        <h2 className="flex items-center gap-2 text-sm font-semibold"><Flag className="h-4 w-4 text-[#90C7FF]" />Delivery milestones</h2>
        {milestones.length
          ? <ul className="mt-2">{milestones.map((m) => <MilestoneRow key={`${m.project}-${m.number}`} m={m} />)}</ul>
          : <p className={`mt-2 text-sm ${noDates ? 'text-amber-100' : 'text-white/60'}`}>
              {noDates
                ? 'No committed delivery dates are configured, so the effect of an issue on delivery cannot be measured. Add them under "milestones" in watch/watch.config.json.'
                : 'No open milestones.'}
            </p>}
      </section>

      <section>
        <h2 className="sr-only">Issues</h2>
        {error && <p role="alert" className="mb-3 rounded-xl bg-red-500/10 border border-red-500/30 p-3 text-sm text-red-200">{error}</p>}
        {shown.length
          ? <ul className="space-y-3">{shown.map((i) => <IssueCard key={`${i.project}-${i.number}`} i={i} nowMs={nowMs} showProject={projects.length > 1} onAck={ack} />)}</ul>
          : <p className="py-10 text-center text-white/50">{{ open: 'Nothing pending. All checks pass.', overdue: 'Nothing overdue.', unacked: 'Every open item has an owner on it.', resolved: 'Nothing resolved in the last 30 days.' }[filter]}</p>}
      </section>
    </div>
  );
}
