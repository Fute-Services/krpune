/** Telegram delivery and the quiet-hours rule. */

export function inQuietHours(hour, quiet) {
  if (!quiet) return false;
  const { from, to } = quiet;
  return from > to ? hour >= from || hour < to : hour >= from && hour < to;
}

/** Critical always goes out. Everything else waits for the morning digest at night. */
export function shouldPush(level, hour, quiet) {
  return level === 'critical' || !inQuietHours(hour, quiet);
}

export function createTelegram({ token = process.env.TELEGRAM_BOT_TOKEN, dryRun = false, log = console.log } = {}) {
  const enabled = Boolean(token);
  async function send(chatId, text) {
    if (!enabled || !chatId) return false;
    if (dryRun) { log('  [dry run] would send to Telegram'); return true; }
    try {
      const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text: text.slice(0, 4000), disable_web_page_preview: true }),
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) log(`  Telegram send failed (HTTP ${res.status})`);
      return res.ok;
    } catch (err) {
      // A failed push must never stop the run: the GitHub issue is the record.
      log(`  Telegram send failed (${err.name})`);
      return false;
    }
  }
  return { enabled, send };
}

/**
 * The team notifications server (api/ in this repo, on Vercel). It keeps the
 * in-app bell's list and sends web push and WhatsApp. Every event goes there,
 * even at night: `push` says whether it may interrupt anyone.
 */
export function toServerEvent(e, cfg, push) {
  const f = e.finding;
  const base = { project: cfg.project, url: e.url, push };
  if (e.type === 'opened' || e.type === 'updated') {
    // e.text is "project - level / title / blank / what / Do this / Owner / ...".
    const body = e.text.split('\n').slice(3).join('\n');
    return { ...base, key: f.key, kind: e.type, level: f.level, title: f.title, body, action: f.todo };
  }
  if (e.type === 'reminder' || e.type === 'escalated' || e.type === 'overdue') {
    const why = {
      reminder: 'Still not fixed. Tap "I am on it" on the team page to acknowledge it.',
      escalated: 'Nobody has acknowledged it.',
      overdue: 'It is past its resolve-by time.',
    }[e.type];
    return {
      ...base, key: f.key, kind: e.type, level: f.level, title: f.title,
      body: `${e.note ? `${e.note}\n\n` : ''}Open for ${e.openFor}. ${why}\nOwner: ${f.ownerText ?? f.owner}\nResolve by: ${f.resolveByText ?? '-'}` +
        (f.impact ? `\nDeadline impact: ${f.impact}` : ''),
      // WhatsApp shows `action` as the message text: the personal note when there is one.
      action: e.note ?? f.todo,
    };
  }
  if (e.type === 'acknowledged') {
    return { ...base, key: f.key, kind: 'acknowledged', level: 'info', title: f.title, body: `${e.by} is on it (replied on GitHub).`, push: false };
  }
  if (e.type === 'resolved') {
    return { ...base, key: e.key ?? e.title, kind: 'resolved', level: e.level ?? 'action', title: e.title, body: `Fixed. It was open for ${e.openFor}.` };
  }
  return null;
}

/**
 * The watcher's two other calls to the team server, both to /api/watch/state:
 *   acks(project)    acknowledgements made on the team page, to copy to GitHub
 *   state(payload)   every open alert, the milestones and this run's checks,
 *                    for the dashboard
 * Either failing is logged and ignored: GitHub stays the record.
 */
export function createStateClient({
  url = process.env.WATCH_NOTIFY_URL,
  secret = process.env.WATCH_INGEST_SECRET,
  dryRun = false,
  log = console.log,
} = {}) {
  const enabled = Boolean(url && secret);
  const stateUrl = url ? url.replace(/\/event\/?$/, '/state') : null;
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` };

  async function acks(project) {
    if (!enabled) return new Map();
    try {
      const res = await fetch(`${stateUrl}?project=${encodeURIComponent(project)}`, { headers, signal: AbortSignal.timeout(20000) });
      if (!res.ok) { log(`  Team server acks failed (HTTP ${res.status})`); return new Map(); }
      const body = await res.json();
      return new Map((body.acks ?? []).map((a) => [Number(a.number), { by: a.by, at: a.at }]));
    } catch (err) {
      log(`  Team server acks failed (${err.name})`);
      return new Map();
    }
  }

  async function state(payload) {
    if (!enabled) return false;
    if (dryRun) { log(`  [dry run] would send the dashboard state: ${payload.issues.length} open, ${payload.milestones.length} milestones`); return true; }
    try {
      const res = await fetch(stateUrl, { method: 'POST', headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(30000) });
      if (!res.ok) log(`  Team server state failed (HTTP ${res.status})`);
      return res.ok;
    } catch (err) {
      log(`  Team server state failed (${err.name})`);
      return false;
    }
  }
  return { enabled, acks, state };
}

export function createServerNotifier({
  url = process.env.WATCH_NOTIFY_URL,
  secret = process.env.WATCH_INGEST_SECRET,
  dryRun = false,
  log = console.log,
} = {}) {
  const enabled = Boolean(url && secret);
  async function send(event) {
    if (!enabled || !event) return false;
    if (dryRun) { log(`  [dry run] would send to the team server: ${event.kind} ${event.title}`); return true; }
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
        body: JSON.stringify(event),
        signal: AbortSignal.timeout(30000),
      });
      if (!res.ok) log(`  Team server failed (HTTP ${res.status})`);
      return res.ok;
    } catch (err) {
      // Like Telegram: never stop the run. The GitHub issue is the record.
      log(`  Team server failed (${err.name})`);
      return false;
    }
  }
  return { enabled, send };
}
