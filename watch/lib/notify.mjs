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
