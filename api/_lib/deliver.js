/**
 * One event from the watcher: store it for the bell, then push it to every
 * subscribed browser and send it on WhatsApp and email.
 *
 * The watcher has already applied quiet hours and decided whether this event
 * should interrupt anyone (`push`). The bell always gets it.
 */
import { sql } from './db.js';
import { sendPush } from './webpush.js';
import { whatsappConfig, recipientsFor, sendWhatsApp } from './whatsapp.js';
import { emailConfig, emailRecipientsFor, sendEmail } from './email.js';

const KINDS = ['opened', 'updated', 'reminder', 'escalated', 'overdue', 'acknowledged', 'resolved', 'digest', 'test'];
const LEVELS = ['critical', 'action', 'info'];

const clip = (s, n) => String(s ?? '').slice(0, n);

export function normalizeEvent(input) {
  const kind = KINDS.includes(input.kind) ? input.kind : null;
  if (!kind) return { error: `kind must be one of: ${KINDS.join(', ')}` };
  if (!input.title) return { error: 'title is required' };
  const url = /^https:\/\//.test(String(input.url ?? '')) ? clip(input.url, 500) : null;
  return {
    event: {
      key: clip(input.key || kind, 200),
      kind,
      level: LEVELS.includes(input.level) ? input.level : 'action',
      title: clip(input.title, 300),
      body: clip(input.body, 4000),
      action: clip(input.action, 500),
      url,
      project: clip(input.project, 80),
      push: input.push !== false,
    },
  };
}

async function logDelivery(notificationId, channel, target, r) {
  await sql(
    `INSERT INTO deliveries (notification_id, channel, target, ok, detail) VALUES ($1, $2, $3, $4, $5)`,
    [notificationId, channel, target, r.ok, clip(r.detail ?? r.status, 200)],
  ).catch(() => {});
}

export async function pushToAll(notificationId, event, { onlyEndpoint } = {}) {
  const subs = onlyEndpoint
    ? await sql(`SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE endpoint = $1`, [onlyEndpoint])
    : await sql(`SELECT endpoint, p256dh, auth FROM push_subscriptions`);
  const data = {
    id: notificationId,
    title: event.title,
    body: clip(event.action || event.body, 300),
    level: event.level,
    kind: event.kind,
    tag: event.key,
    url: `/team#n${notificationId}`,
  };
  let sent = 0;
  // One bad subscriber, or one failed bookkeeping query, must not stop the
  // others or the WhatsApp messages that follow.
  await Promise.all(subs.map(async (s) => {
    let r;
    try {
      r = await sendPush(s, data, { urgency: event.level === 'critical' ? 'high' : 'normal' });
    } catch (err) {
      r = { ok: false, gone: false, status: 0, detail: err?.name ?? 'error' };
    }
    if (r.ok) sent++;
    const bookkeeping = r.ok
      ? sql(`UPDATE push_subscriptions SET last_ok_at = now(), failures = 0 WHERE endpoint = $1`, [s.endpoint])
      : r.gone
        ? sql(`DELETE FROM push_subscriptions WHERE endpoint = $1`, [s.endpoint])
        : sql(`UPDATE push_subscriptions SET failures = failures + 1 WHERE endpoint = $1`, [s.endpoint]);
    await bookkeeping.catch((err) => console.error('push bookkeeping failed', err?.message));
    let host = 'invalid';
    try { host = new URL(s.endpoint).host; } catch { /* keep 'invalid' */ }
    await logDelivery(notificationId, 'push', host, r);
  }));
  return { subscribers: subs.length, sent };
}

export async function deliver(event) {
  const [row] = await sql(
    `INSERT INTO notifications (key, kind, level, title, body, url, project) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [event.key, event.kind, event.level, event.title, event.body, event.url, event.project ?? ''],
  );
  const id = Number(row.id);
  const result = { id, push: null, whatsapp: null, email: null };

  // Email never interrupts anyone, so quiet hours do not hold it back: an
  // overdue alert at night is in the inbox by morning.
  const mail = emailConfig();
  if (mail) {
    const targets = emailRecipientsFor(event, mail.recipients);
    let sent = 0;
    for (const t of targets) {
      const r = await sendEmail(mail, t.to, event).catch((err) => ({ ok: false, status: 0, detail: err?.name ?? 'error' }));
      if (r.ok) sent++;
      await logDelivery(id, 'email', t.to.replace(/^(.).*@/, '$1…@'), r);
    }
    result.email = { recipients: targets.length, sent };
  }

  if (!event.push) return result;

  result.push = await pushToAll(id, event);

  const wa = whatsappConfig();
  if (wa) {
    const targets = recipientsFor(event, wa.recipients);
    let sent = 0;
    for (const t of targets) {
      const r = await sendWhatsApp(wa, t.to, event).catch((err) => ({ ok: false, status: 0, detail: err?.name ?? 'error' }));
      if (r.ok) sent++;
      await logDelivery(id, 'whatsapp', `…${t.to.slice(-4)}`, r);
    }
    result.whatsapp = { recipients: targets.length, sent };
  }
  return result;
}
