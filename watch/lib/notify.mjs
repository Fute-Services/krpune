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
  if (e.type === 'reminder' || e.type === 'escalated') {
    return {
      ...base, key: f.key, kind: e.type, level: f.level, title: f.title,
      body: `Open for ${e.openFor}. ${e.type === 'escalated' ? 'Nobody has responded.' : 'Reply on the issue to stop reminders.'}`,
      action: f.todo,
    };
  }
  if (e.type === 'resolved') {
    return { ...base, key: e.key ?? e.title, kind: 'resolved', level: e.level ?? 'action', title: e.title, body: `Fixed. It was open for ${e.openFor}.` };
  }
  return null;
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
