// POST /api/watch/event   (Authorization: Bearer WATCH_INGEST_SECRET)
// { key, kind, level, title, body, action, url, project, push }
// Called by Project Watch (watch/run.mjs) for every alert change.
import { ensureSchema } from '../_lib/db.js';
import { requireWatcher } from '../_lib/auth.js';
import { route, send, jsonBody } from '../_lib/http.js';
import { normalizeEvent, deliver } from '../_lib/deliver.js';

export default route(['POST'], async (req, res) => {
  requireWatcher(req);
  const { event, error } = normalizeEvent(jsonBody(req));
  if (error) return send(res, 400, { error });
  await ensureSchema();
  send(res, 200, await deliver(event));
});
