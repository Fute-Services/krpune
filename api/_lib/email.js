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
  const project = event.project || 'Project Watch';
  const subject = event.kind === 'digest' || event.kind === 'test'
    ? `${project} · ${event.title}`
    : `${project} · ${SUBJECT_TAG[event.kind] ?? event.kind}: ${event.title}`;
  return subject.replace(/[\r\n]+/g, ' ').slice(0, 200);
}

/** Plain text first: it is what most phones preview, and it never breaks. */
export function emailText(event, siteUrl) {
  const lines = [event.title, ''];
  if (event.action && event.action !== event.body) lines.push(event.action, '');
  if (event.body) lines.push(event.body, '');
  if (siteUrl) lines.push(`Team dashboard: ${siteUrl}/team`);
  if (event.url) lines.push(`Details: ${event.url}`);
  return lines.join('\n');
}

// ---- HTML ---------------------------------------------------------------------
// Table layout and inline styles only: that is what Gmail and Outlook render.

const INK = '#101828';
const MUTED = '#667085';
const LINE = '#EAECF0';
const STATUS = {
  OVERDUE: { label: 'Overdue', bg: '#FEE4E2', fg: '#B42318' },
  URGENT: { label: 'Urgent', bg: '#FEE4E2', fg: '#B42318' },
  'Action needed': { label: 'Action needed', bg: '#FEF0C7', fg: '#B54708' },
  Info: { label: 'Info', bg: '#F2F4F7', fg: '#344054' },
};
const KIND_STYLE = {
  overdue: STATUS.OVERDUE,
  opened: STATUS.URGENT,
  escalated: { label: 'No response', bg: '#FEF0C7', fg: '#B54708' },
  digest: { label: 'Daily summary', bg: '#EFF8FF', fg: '#175CD3' },
  test: STATUS.Info,
};

const chip = ({ label, bg, fg }) =>
  `<span style="display:inline-block;padding:2px 10px;border-radius:999px;background:${bg};color:${fg};font-size:12px;font-weight:600">${escapeHtml(label)}</span>`;

const p = (text, style = '') => `<p style="margin:0 0 12px;${style}">${escapeHtml(text)}</p>`;

/**
 * The digest's body is "Section:" headings and "- item" lines. An item that
 * reads "STATUS: title. Owner: x. Due y. Not acknowledged yet." becomes a card.
 */
export function digestSections(body) {
  const sections = [];
  for (const raw of String(body ?? '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (/^[^-].*:$/.test(line)) { sections.push({ heading: line.slice(0, -1), items: [], notes: [] }); continue; }
    if (!sections.length) sections.push({ heading: '', items: [], notes: [] });
    const cur = sections[sections.length - 1];
    if (line.startsWith('- ')) cur.items.push(line.slice(2)); else cur.notes.push(line);
  }
  return sections;
}

export function digestItem(text) {
  const m = /^(OVERDUE|URGENT|Action needed|Info): (.+?)\. Owner: (.+?)\.(.*)$/.exec(text);
  if (!m) return null;
  return { status: STATUS[m[1]], title: m[2], owner: m[3], rest: m[4].trim() };
}

function digestHtml(body) {
  return digestSections(body).map((sec) => {
    const items = sec.items.map((it) => {
      const card = digestItem(it);
      if (!card) return `<tr><td style="padding:5px 0;font-size:14px;color:${INK}">${escapeHtml(it)}</td></tr>`;
      return `<tr><td style="padding:8px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid ${LINE};border-radius:10px"><tr><td style="padding:14px 16px">` +
        `${chip(card.status)}<div style="margin:8px 0 6px;font-size:15px;font-weight:600;color:${INK}">${escapeHtml(card.title)}</div>` +
        `<div style="font-size:13px;color:${MUTED}">Owner: ${escapeHtml(card.owner)}${card.rest ? ` · ${escapeHtml(card.rest)}` : ''}</div>` +
        '</td></tr></table></td></tr>';
    }).join('');
    const notes = sec.notes.map((n) => `<tr><td style="padding:6px 0;color:${MUTED};font-size:13px">${escapeHtml(n)}</td></tr>`).join('');
    const heading = sec.heading
      ? `<tr><td style="padding:20px 0 4px;font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:${MUTED}">${escapeHtml(sec.heading)}</td></tr>`
      : '';
    return heading + items + notes;
  }).join('');
}

function alertHtml(event) {
  // The body is the note, then "Key: value" lines (Owner, Resolve by, Deadline impact).
  const rows = [];
  const text = [];
  for (const line of String(event.body ?? '').split('\n')) {
    const m = /^(Owner|Resolve by|Deadline impact|Do this|Open for): (.+)$/.exec(line.trim());
    if (m) rows.push([m[1], m[2]]);
    else if (line.trim() && line.trim() !== String(event.action ?? '').trim()) text.push(line.trim());
  }
  const note = event.action ? `<tr><td style="padding:4px 0 12px;font-size:16px;line-height:1.55;color:${INK}">${escapeHtml(event.action)}</td></tr>` : '';
  const other = text.map((t) => `<tr><td style="padding:0 0 10px;color:${MUTED};font-size:14px">${escapeHtml(t)}</td></tr>`).join('');
  const facts = rows.length
    ? `<tr><td style="padding:8px 0 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid ${LINE}">` +
      rows.map(([k, v]) => `<tr><td style="padding:10px 12px 10px 0;width:130px;vertical-align:top;font-size:13px;color:${MUTED}">${escapeHtml(k)}</td><td style="padding:10px 0;font-size:14px;color:${INK}">${escapeHtml(v)}</td></tr>`).join('') +
      '</table></td></tr>'
    : '';
  return note + other + facts;
}

export function emailHtml(event, siteUrl) {
  const style = KIND_STYLE[event.kind] ?? STATUS.Info;
  const project = event.project || 'Project Watch';
  const button = siteUrl
    ? `<tr><td style="padding:24px 0 0"><a href="${escapeHtml(siteUrl)}/team" style="display:inline-block;padding:11px 20px;border-radius:8px;background:#1D4ED8;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px">Open the team dashboard</a></td></tr>`
    : '';
  const details = event.url && event.kind !== 'digest'
    ? `<tr><td style="padding:10px 0 0;font-size:13px"><a href="${escapeHtml(event.url)}" style="color:#1D4ED8">See the full history of this alert</a></td></tr>`
    : '';
  return [
    `<div style="margin:0;padding:24px 12px;background:#F2F4F7">`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:12px;font-family:Segoe UI,Helvetica,Arial,sans-serif;color:${INK}">`,
    `<tr><td style="padding:18px 28px;border-bottom:1px solid ${LINE};font-size:13px;color:${MUTED}"><strong style="color:${INK}">${escapeHtml(project)}</strong> · Project Watch</td></tr>`,
    '<tr><td style="padding:24px 28px 28px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">',
    `<tr><td>${chip(style)}</td></tr>`,
    `<tr><td style="padding:10px 0 8px;font-size:21px;line-height:1.3;font-weight:700;color:${INK}">${escapeHtml(event.title)}</td></tr>`,
    event.kind === 'digest' ? digestHtml(event.body) : alertHtml(event),
    button,
    details,
    '</table></td></tr>',
    `<tr><td style="padding:16px 28px;border-top:1px solid ${LINE};font-size:12px;color:${MUTED}">You get this because you are on the ${escapeHtml(project)} alert list.</td></tr>`,
    '</table></div>',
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
