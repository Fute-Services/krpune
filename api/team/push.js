// POST /api/team/push
//   { action: 'subscribe',   subscription, label }
//   { action: 'unsubscribe', endpoint }
//   { action: 'test',        endpoint }   sends a test push to this device only
import { ensureSchema, sql } from '../_lib/db.js';
import { requireTeam } from '../_lib/auth.js';
import { route, send, jsonBody, HttpError } from '../_lib/http.js';
import { vapidKeys, validSubscriptionKeys } from '../_lib/webpush.js';
import { pushToAll } from '../_lib/deliver.js';

function validEndpoint(endpoint) {
  try {
    return new URL(endpoint).protocol === 'https:' ? endpoint : null;
  } catch {
    return null;
  }
}

export default route(['POST'], async (req, res) => {
  requireTeam(req);
  await ensureSchema();
  const body = jsonBody(req);

  if (body.action === 'subscribe') {
    if (!vapidKeys()) throw new HttpError(503, 'Push is not set up on the server (VAPID keys missing).');
    const s = body.subscription ?? {};
    const endpoint = validEndpoint(s.endpoint);
    if (!endpoint || !validSubscriptionKeys(s.keys)) throw new HttpError(400, 'Invalid subscription.');
    await sql(
      `INSERT INTO push_subscriptions (endpoint, p256dh, auth, label) VALUES ($1, $2, $3, $4)
       ON CONFLICT (endpoint) DO UPDATE SET p256dh = $2, auth = $3, label = $4, failures = 0`,
      [endpoint, s.keys.p256dh, s.keys.auth, String(body.label ?? '').slice(0, 80)],
    );
    return send(res, 200, { ok: true });
  }

  if (body.action === 'unsubscribe') {
    await sql(`DELETE FROM push_subscriptions WHERE endpoint = $1`, [String(body.endpoint ?? '')]);
    return send(res, 200, { ok: true });
  }

  if (body.action === 'test') {
    const event = {
      key: 'test', kind: 'test', level: 'info',
      title: 'Test notification',
      body: 'Push notifications work on this device.',
    };
    const result = await pushToAll(0, event, { onlyEndpoint: String(body.endpoint ?? '') });
    if (!result.subscribers) throw new HttpError(404, 'This device is not subscribed.');
    return send(res, 200, { ok: result.sent > 0 });
  }

  throw new HttpError(400, 'Unknown action.');
});
