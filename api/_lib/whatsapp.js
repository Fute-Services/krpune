/**
 * WhatsApp through Meta's WhatsApp Cloud API.
 *
 * A business may only start a conversation with an approved template, so
 * every alert is sent as the template named in WHATSAPP_TEMPLATE. Its text is
 * in api/README.md and must be approved in WhatsApp Manager first.
 *
 * WHATSAPP_RECIPIENTS lists who gets what, comma separated:
 *   +919812345678:all        every alert that is pushed
 *   +919800000000:critical   critical alerts only
 *   +919811111111:lead       critical alerts, plus "nobody responded"
 */

export function whatsappConfig(env = process.env) {
  const token = env.WHATSAPP_TOKEN;
  const phoneNumberId = env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneNumberId) return null;
  return {
    token,
    phoneNumberId,
    template: env.WHATSAPP_TEMPLATE || 'project_watch_alert',
    language: env.WHATSAPP_TEMPLATE_LANG || 'en',
    version: env.WHATSAPP_API_VERSION || 'v23.0',
    recipients: parseRecipients(env.WHATSAPP_RECIPIENTS),
  };
}

export function parseRecipients(text = '') {
  return String(text)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const [number, mode = 'all'] = entry.split(':').map((s) => s.trim());
      return { to: number.replace(/[^\d]/g, ''), mode: ['all', 'critical', 'lead'].includes(mode) ? mode : 'all' };
    })
    .filter((r) => r.to.length >= 10);
}

/** Who should get this event. Digests stay out of WhatsApp: they are too long. */
export function recipientsFor(event, recipients) {
  if (event.kind === 'digest' || event.kind === 'test' || event.kind === 'acknowledged') return [];
  // Nobody answered: the lead. Past its resolve-by time: the lead and the owners.
  if (event.kind === 'escalated') return recipients.filter((r) => r.mode === 'lead');
  if (event.kind === 'overdue') return recipients.filter((r) => r.mode === 'lead' || r.mode === 'all');
  if (event.level === 'critical') return recipients;
  return recipients.filter((r) => r.mode === 'all');
}

/**
 * Template parameters may not contain newlines, tabs or more than four spaces
 * in a row, and Meta rejects very long ones.
 */
export function cleanParam(text, max = 300) {
  const flat = String(text ?? '').replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim();
  return (flat.length > max ? `${flat.slice(0, max - 1)}…` : flat) || '-';
}

const KIND_LABEL = {
  opened: 'New',
  updated: 'Updated',
  reminder: 'Still not fixed',
  escalated: 'No response',
  overdue: 'Overdue',
  resolved: 'Resolved',
};

/** The four values for the template's {{1}}..{{4}}. */
export function templateParams(event) {
  const level = event.kind === 'resolved' ? 'Resolved' : event.level === 'critical' ? 'Critical' : 'Action needed';
  const head = `${event.project ?? 'Project'} - ${level}${event.kind && event.kind !== 'opened' && event.kind !== 'resolved' ? ` (${KIND_LABEL[event.kind] ?? event.kind})` : ''}`;
  return [cleanParam(head, 120), cleanParam(event.title, 300), cleanParam(event.action || event.body, 500), cleanParam(event.url, 300)];
}

export async function sendWhatsApp(cfg, to, event) {
  const res = await fetch(`https://graph.facebook.com/${cfg.version}/${cfg.phoneNumberId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to,
      type: 'template',
      template: {
        name: cfg.template,
        language: { code: cfg.language },
        components: [{
          type: 'body',
          parameters: templateParams(event).map((text) => ({ type: 'text', text })),
        }],
      },
    }),
    signal: AbortSignal.timeout(15000),
  }).catch((err) => ({ ok: false, status: 0, json: async () => ({ error: { message: err.name } }) }));
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, detail: res.ok ? (body.messages?.[0]?.id ?? '') : (body.error?.message ?? '').slice(0, 200) };
}
