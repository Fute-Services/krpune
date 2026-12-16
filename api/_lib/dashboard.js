/**
 * The management dashboard behind /team: every alert with its owner, action,
 * resolve-by time, delivery impact and acknowledgement; the committed
 * milestones; and whether the watcher itself is running. For every project
 * that reports here.
 *
 * The watcher sends the whole picture on every run (POST /api/watch/state),
 * so a missed event can never leave the dashboard wrong for long. An alert
 * that is no longer in the picture has been resolved.
 */
import { sql } from './db.js';

const clip = (s, n) => String(s ?? '').slice(0, n);
const iso = (s) => (s && !Number.isNaN(Date.parse(s)) ? new Date(s).toISOString() : null);
const LEVELS = ['critical', 'action', 'info'];
const MILESTONE_STATUS = ['done', 'ok', 'risk', 'slip', 'overdue'];

/** Checks and trims what the watcher sent. */
export function normalizeState(input) {
  const project = clip(input?.project, 80).trim();
  if (!project) return { error: 'project is required' };
  const ranAt = iso(input.ranAt);
  if (!ranAt) return { error: 'ranAt is required' };
  const issues = (Array.isArray(input.issues) ? input.issues : []).slice(0, 200)
    .filter((i) => Number.isInteger(i?.number) && i.number > 0 && i.key && iso(i.openedAt))
    .map((i) => ({
      number: i.number,
      key: clip(i.key, 200),
      url: /^https:\/\//.test(String(i.url ?? '')) ? clip(i.url, 500) : null,
      title: clip(i.title, 300),
      level: LEVELS.includes(i.level) ? i.level : 'action',
      check: clip(i.check, 40),
      owner: clip(i.owner, 200),
      assignees: (Array.isArray(i.assignees) ? i.assignees : []).map((a) => clip(a, 60)).join(','),
      action: clip(i.action, 1000),
      impact: clip(i.impact, 1000),
      what: clip(i.what, 2000),
      openedAt: iso(i.openedAt),
      resolveBy: iso(i.resolveBy),
      ackBy: i.ackBy ? clip(i.ackBy, 80) : null,
      ackAt: iso(i.ackAt),
      ackSource: i.ackSource ? clip(i.ackSource, 20) : null,
      escalated: Boolean(i.escalated),
      reminders: Number.isInteger(i.reminders) ? i.reminders : 0,
      lastReminderAt: iso(i.lastReminderAt),
      drill: Boolean(i.drill),
    }));
  const milestones = (Array.isArray(input.milestones) ? input.milestones : []).slice(0, 100)
    .filter((m) => Number.isInteger(m?.number) && /^\d{4}-\d{2}-\d{2}$/.test(m.due ?? ''))
    .map((m) => ({
      number: m.number,
      title: clip(m.title, 200),
      due: m.due,
      url: /^https:\/\//.test(String(m.url ?? '')) ? clip(m.url, 500) : null,
      open: Number(m.open) || 0,
      work: Number(m.work) || 0,
      daysLeft: Number(m.daysLeft) || 0,
      slack: Number(m.slack) || 0,
      status: MILESTONE_STATUS.includes(m.status) ? m.status : 'ok',
    }));
  const checks = (Array.isArray(input.checks) ? input.checks : []).slice(0, 30).map((c) => ({
    name: clip(c?.name, 40), ran: Boolean(c?.ran), findings: Number(c?.findings) || 0, reason: c?.reason ? clip(c.reason, 200) : null,
  }));
  return {
    state: {
      project, ranAt, issues, milestones, checks,
      repo: clip(input.repo, 120), siteUrl: clip(input.siteUrl, 200), trigger: clip(input.trigger, 40),
      milestonesConfigured: Number(input.milestonesConfigured) || 0,
    },
  };
}

/**
 * Where an alert stands, for the dashboard. Pure.
 *   resolved | overdue | open (pending), plus whether anyone is on it.
 */
export function issueStatus(row, nowMs = Date.now()) {
  if (row.resolved_at) {
    const late = row.resolve_by && Date.parse(row.resolved_at) > Date.parse(row.resolve_by);
    return { status: 'resolved', late: Boolean(late) };
  }
  const overdue = Boolean(row.resolve_by) && nowMs > Date.parse(row.resolve_by);
  return { status: overdue ? 'overdue' : 'pending', acknowledged: Boolean(row.acked_at), late: overdue };
}

export async function saveState(s) {
  await sql(
    `INSERT INTO watch_runs (project, repo, site_url, ran_at, trigger, checks, milestones_configured) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [s.project, s.repo, s.siteUrl, s.ranAt, s.trigger, JSON.stringify(s.checks), s.milestonesConfigured],
  );
  await sql(`DELETE FROM watch_runs WHERE ran_at < now() - interval '14 days'`).catch(() => {});

  if (s.issues.length) {
    // One statement for all of them. An acknowledgement, once made, is kept:
    // the watcher may not have copied a team-page one to GitHub yet.
    await sql(
      `INSERT INTO watch_issues AS w (project, number, key, url, title, level, check_name, owner, assignees, action, impact, what,
                                opened_at, resolve_by, acked_by, acked_at, ack_source, escalated, reminders, last_reminder_at, drill, resolved_at, updated_at)
       SELECT $1, x.number, x.key, x.url, x.title, x.level, x."check", x.owner, x.assignees, x.action, x.impact, x.what,
              x."openedAt", x."resolveBy", x."ackBy", x."ackAt", x."ackSource", x.escalated, x.reminders, x."lastReminderAt", x.drill, NULL, now()
       FROM jsonb_to_recordset($2::jsonb) AS x(number int, key text, url text, title text, level text, "check" text, owner text,
              assignees text, action text, impact text, what text, "openedAt" timestamptz, "resolveBy" timestamptz, "ackBy" text,
              "ackAt" timestamptz, "ackSource" text, escalated boolean, reminders int, "lastReminderAt" timestamptz, drill boolean)
       ON CONFLICT (project, number) DO UPDATE SET
         key = EXCLUDED.key, url = COALESCE(EXCLUDED.url, w.url), title = EXCLUDED.title, level = EXCLUDED.level,
         check_name = EXCLUDED.check_name,
         owner = COALESCE(NULLIF(EXCLUDED.owner, ''), w.owner),
         assignees = COALESCE(NULLIF(EXCLUDED.assignees, ''), w.assignees),
         action = COALESCE(NULLIF(EXCLUDED.action, ''), w.action),
         impact = COALESCE(NULLIF(EXCLUDED.impact, ''), w.impact),
         what = COALESCE(NULLIF(EXCLUDED.what, ''), w.what),
         resolve_by = COALESCE(EXCLUDED.resolve_by, w.resolve_by),
         acked_by = COALESCE(w.acked_by, EXCLUDED.acked_by),
         acked_at = COALESCE(w.acked_at, EXCLUDED.acked_at),
         ack_source = COALESCE(w.ack_source, EXCLUDED.ack_source),
         escalated = EXCLUDED.escalated, reminders = EXCLUDED.reminders, last_reminder_at = EXCLUDED.last_reminder_at,
         drill = EXCLUDED.drill, resolved_at = NULL, updated_at = now()`,
      [s.project, JSON.stringify(s.issues)],
    );
  }
  // Whatever the watcher no longer lists is closed on GitHub: resolved.
  await sql(
    `UPDATE watch_issues SET resolved_at = $2, updated_at = now()
     WHERE project = $1 AND resolved_at IS NULL
       AND number NOT IN (SELECT (jsonb_array_elements_text($3::jsonb))::int)`,
    [s.project, s.ranAt, JSON.stringify(s.issues.map((i) => i.number))],
  );

  // Milestones: the watcher's list is the whole list.
  if (s.milestones.length) {
    await sql(
      `INSERT INTO watch_milestones AS m (project, number, title, due, url, open_tasks, work_days, days_left, slack, status, updated_at)
       SELECT $1, x.number, x.title, x.due, x.url, x.open, x.work, x."daysLeft", x.slack, x.status, now()
       FROM jsonb_to_recordset($2::jsonb) AS x(number int, title text, due date, url text, open int, work real, "daysLeft" int, slack real, status text)
       ON CONFLICT (project, number) DO UPDATE SET title = EXCLUDED.title, due = EXCLUDED.due, url = EXCLUDED.url,
         open_tasks = EXCLUDED.open_tasks, work_days = EXCLUDED.work_days, days_left = EXCLUDED.days_left,
         slack = EXCLUDED.slack, status = EXCLUDED.status, updated_at = now()`,
      [s.project, JSON.stringify(s.milestones)],
    );
  }
  // Only trust an empty list when the deadline check ran.
  if (s.milestones.length || s.checks.some((c) => c.name === 'deadlines' && c.ran)) {
    await sql(
      `DELETE FROM watch_milestones WHERE project = $1 AND number NOT IN (SELECT (jsonb_array_elements_text($2::jsonb))::int)`,
      [s.project, JSON.stringify(s.milestones.map((m) => m.number))],
    );
  }
}

/** Team-page acknowledgements on open alerts, for the watcher to copy to GitHub. */
export async function teamAcks(project) {
  const rows = await sql(
    `SELECT number, acked_by, acked_at FROM watch_issues
     WHERE project = $1 AND resolved_at IS NULL AND ack_source = 'team'`,
    [project],
  );
  return rows.map((r) => ({ number: Number(r.number), by: r.acked_by, at: new Date(r.acked_at).toISOString() }));
}

/** "I am on it", from the team page. Returns the alert, or null if it is not open. */
export async function acknowledge({ project, number, by }) {
  const [row] = await sql(
    `UPDATE watch_issues SET acked_by = $3, acked_at = now(), ack_source = 'team', updated_at = now()
     WHERE project = $1 AND number = $2 AND resolved_at IS NULL AND acked_at IS NULL
     RETURNING project, number, key, title, url, level`,
    [project, number, by],
  );
  return row ?? null;
}

export async function readDashboard() {
  const issues = await sql(
    `SELECT project, number, key, url, title, level, check_name, owner, assignees, action, impact, what,
            opened_at, resolve_by, resolved_at, acked_by, acked_at, ack_source, escalated, reminders, last_reminder_at, drill
     FROM watch_issues
     WHERE resolved_at IS NULL OR resolved_at > now() - interval '30 days'
     ORDER BY resolved_at IS NOT NULL, resolve_by NULLS LAST, opened_at DESC
     LIMIT 300`,
  );
  const milestones = await sql(
    `SELECT project, number, title, due, url, open_tasks, work_days, days_left, slack, status
     FROM watch_milestones ORDER BY due`,
  );
  const runs = await sql(
    `SELECT DISTINCT ON (project) project, repo, site_url, ran_at, trigger, checks, milestones_configured,
            (SELECT count(*)::int FROM watch_runs r2 WHERE r2.project = r.project AND r2.ran_at > now() - interval '24 hours') AS runs_24h
     FROM watch_runs r ORDER BY project, ran_at DESC`,
  );
  const nowMs = Date.now();
  const toIso = (v) => (v ? new Date(v).toISOString() : null);
  return {
    now: new Date(nowMs).toISOString(),
    issues: issues.map((r) => ({
      project: r.project, number: Number(r.number), key: r.key, url: r.url, title: r.title, level: r.level,
      check: r.check_name, owner: r.owner, assignees: r.assignees ? r.assignees.split(',') : [],
      action: r.action, impact: r.impact, what: r.what,
      openedAt: toIso(r.opened_at), resolveBy: toIso(r.resolve_by), resolvedAt: toIso(r.resolved_at),
      ackBy: r.acked_by, ackAt: toIso(r.acked_at), ackSource: r.ack_source,
      escalated: r.escalated, reminders: Number(r.reminders), lastReminderAt: toIso(r.last_reminder_at), drill: r.drill,
      ...issueStatus(r, nowMs),
    })),
    milestones: milestones.map((m) => ({
      project: m.project, number: Number(m.number), title: m.title,
      due: typeof m.due === 'string' ? m.due.slice(0, 10) : new Date(m.due).toISOString().slice(0, 10),
      url: m.url, open: Number(m.open_tasks), work: Number(m.work_days), daysLeft: Number(m.days_left),
      slack: Number(m.slack), status: m.status,
    })),
    projects: runs.map((r) => {
      let checks = [];
      try { checks = JSON.parse(r.checks); } catch { /* keep [] */ }
      return {
        project: r.project, repo: r.repo, siteUrl: r.site_url, lastRunAt: toIso(r.ran_at), trigger: r.trigger,
        runs24h: Number(r.runs_24h), checks, milestonesConfigured: Number(r.milestones_configured),
      };
    }),
  };
}
