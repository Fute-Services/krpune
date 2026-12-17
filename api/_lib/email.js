/**
 * Email through Resend (https://resend.com), one HTTPS call per message.
 *
 * Email carries what is worth reading at a desk, and stays well inside the
 * free plan's 100 emails a day:
 *   digest              the morning summary, to everyone on the list
 *   opened (critical)   a new urgent alert, to everyone
 *   overdue             past its resolve-by time: the lead and "all"
 *   escalated           nobody acknowledged it: the lead
 *   test                a test from the team page, to everyone
 * Reminders stay on WhatsApp, push and the bell: one email every 30 minutes
 * would only teach people to ignore them.
 *
 * EMAIL_RECIPIENTS lists who gets what, comma separated:
 *   anil@futeservices.com:all    everything above except "escalated"
 *   lead@futeservices.com:lead   everything above
 */

const MODES = ['all', 'lead'];

export function emailConfig(env = process.env) {
  const apiKey = env.RESEND_API_KEY;
  const from = env.EMAIL_FROM;
  if (!apiKey || !from) return null;
  return { apiKey, from, recipients: parseEmailRecipients(env.EMAIL_RECIPIENTS) };
}

export function parseEmailRecipients(text = '') {
  return String(text)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const i = entry.lastIndexOf(':');
      const [to, mode] = i > 0 && MODES.includes(entry.slice(i + 1).trim())
        ? [entry.slice(0, i).trim(), entry.slice(i + 1).trim()]
        : [entry, 'all'];
      return { to: to.toLowerCase(), mode };
    })
    .filter((r) => /^[^\s@,:]+@[^\s@,:]+\.[^\s@,:]+$/.test(r.to));
}

export function emailRecipientsFor(event, recipients) {
  const lead = recipients.filter((r) => r.mode === 'lead');
  if (event.kind === 'escalated') return lead;
  if (event.kind === 'digest' || event.kind === 'test' || event.kind === 'overdue') return recipients;
  if (event.kind === 'opened' && event.level === 'critical') return recipients;
  return [];
}

const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const SUBJECT_TAG = { opened: 'Urgent', overdue: 'Overdue', escalated: 'No response', digest: 'Daily summary', test: 'Test' };

export function emailSubject(event) {
  const tag = SUBJECT_TAG[event.kind] ?? event.kind;
  return `[${event.project || 'Project Watch'}] ${tag}: ${event.title}`.replace(/[\r\n]+/g, ' ').slice(0, 200);
}

/** Plain text first: it is what most phones preview, and it never breaks. */
export function emailText(event, siteUrl) {
  const lines = [event.title, ''];
  if (event.action && event.action !== event.body) lines.push(event.action, '');
  if (event.body) lines.push(event.body, '');
  if (event.url) lines.push(`Details: ${event.url}`);
  if (siteUrl) lines.push(`Team dashboard: ${siteUrl}/team`);
  return lines.join('\n');
}

export function emailHtml(event, siteUrl) {
  const color = event.kind === 'overdue' || event.level === 'critical' ? '#b42318' : event.kind === 'escalated' ? '#b54708' : '#344054';
  const para = (t) => `<p style="margin:0 0 12px;white-space:pre-wrap">${escapeHtml(t)}</p>`;
  return [
    '<div style="font-family:Segoe UI,Arial,sans-serif;font-size:15px;line-height:1.5;color:#101828;max-width:600px">',
    `<p style="margin:0 0 4px;font-size:12px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:${color}">${escapeHtml(SUBJECT_TAG[event.kind] ?? event.kind)} · ${escapeHtml(event.project || 'Project Watch')}</p>`,
    `<h2 style="margin:0 0 16px;font-size:18px">${escapeHtml(event.title)}</h2>`,
    event.action && event.action !== event.body ? para(event.action) : '',
    event.body ? para(event.body) : '',
    event.url ? `<p style="margin:16px 0 0"><a href="${escapeHtml(event.url)}">Open the details</a></p>` : '',
    siteUrl ? `<p style="margin:4px 0 0"><a href="${escapeHtml(siteUrl)}/team">Team dashboard</a></p>` : '',
    '<p style="margin:24px 0 0;font-size:12px;color:#667085">Sent by Project Watch.</p>',
    '</div>',
  ].join('');
}

export async function sendEmail(cfg, to, event, { siteUrl = process.env.SITE_URL } = {}) {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: cfg.from,
      to: [to],
      subject: emailSubject(event),
      text: emailText(event, siteUrl),
      html: emailHtml(event, siteUrl),
    }),
    signal: AbortSignal.timeout(15000),
  }).catch((err) => ({ ok: false, status: 0, json: async () => ({ message: err.name }) }));
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, detail: res.ok ? (body.id ?? '') : String(body.message ?? '').slice(0, 200) };
}
