// /api/watch/state   (Authorization: Bearer WATCH_INGEST_SECRET)
//   GET  ?project=KRC%20Pune  ->  { acks: [{ number, by, at }] }
//        acknowledgements made on the team page, for the watcher to copy to GitHub
//   POST { project, ranAt, checks, issues, milestones, ... }  ->  { ok }
//        the whole picture after each watcher run, for the dashboard
import { ensureSchema } from '../_lib/db.js';
import { requireWatcher } from '../_lib/auth.js';
import { route, send, jsonBody, HttpError } from '../_lib/http.js';
import { normalizeState, saveState, teamAcks } from '../_lib/dashboard.js';

export default route(['GET', 'POST'], async (req, res) => {
  requireWatcher(req);
  await ensureSchema();
  if (req.method === 'GET') {
    const project = new URL(req.url, 'http://local').searchParams.get('project');
    if (!project) throw new HttpError(400, 'project is required');
    return send(res, 200, { acks: await teamAcks(project) });
  }
  const { state, error } = normalizeState(jsonBody(req));
  if (error) return send(res, 400, { error });
  await saveState(state);
  send(res, 200, { ok: true, issues: state.issues.length, milestones: state.milestones.length });
});
