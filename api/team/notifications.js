// GET /api/team/notifications?before=<id>&limit=<n>
// The bell's list, newest first, plus what the page needs to offer push.
import { ensureSchema, sql } from '../_lib/db.js';
import { requireTeam } from '../_lib/auth.js';
import { route, send } from '../_lib/http.js';
import { vapidKeys } from '../_lib/webpush.js';
import { whatsappConfig } from '../_lib/whatsapp.js';

export default route(['GET'], async (req, res) => {
  requireTeam(req);
  await ensureSchema();

  const url = new URL(req.url, 'http://local');
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 50, 1), 100);
  const before = Number(url.searchParams.get('before')) || null;

  const rows = before
    ? await sql(`SELECT id, key, kind, level, title, body, url, project, created_at FROM notifications WHERE id < $1 ORDER BY id DESC LIMIT $2`, [before, limit])
    : await sql(`SELECT id, key, kind, level, title, body, url, project, created_at FROM notifications ORDER BY id DESC LIMIT $1`, [limit]);

  send(res, 200, {
    items: rows.map((r) => ({ ...r, id: Number(r.id), created_at: new Date(r.created_at).toISOString() })),
    vapidPublicKey: vapidKeys()?.publicKey ?? null,
    whatsapp: Boolean(whatsappConfig()),
  });
});
