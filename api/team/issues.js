// /api/team/issues   (team token)
//   GET   the dashboard: alerts with owner, action, resolve-by, impact and
//         status; milestones; and when each project's watcher last ran
//   POST  { action: 'ack', project, number, by }   "I am on it"
import { ensureSchema } from '../_lib/db.js';
import { requireTeam } from '../_lib/auth.js';
import { route, send, jsonBody, HttpError } from '../_lib/http.js';
import { readDashboard, acknowledge } from '../_lib/dashboard.js';
import { deliver } from '../_lib/deliver.js';

export default route(['GET', 'POST'], async (req, res) => {
  requireTeam(req);
  await ensureSchema();
  if (req.method === 'GET') return send(res, 200, await readDashboard());

  const body = jsonBody(req);
  if (body.action !== 'ack') throw new HttpError(400, 'Unknown action.');
  const by = String(body.by ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const number = Number(body.number);
  const project = String(body.project ?? '').slice(0, 80);
  if (!by) throw new HttpError(400, 'Say who is on it.');
  if (!Number.isInteger(number) || !project) throw new HttpError(400, 'Which alert?');

  const row = await acknowledge({ project, number, by });
  if (!row) throw new HttpError(409, 'This alert is already acknowledged or resolved.');
  // Into the bell, so everyone sees who took it. No push: nobody needs waking for this.
  await deliver({
    key: row.key, kind: 'acknowledged', level: 'info', project,
    title: `${by} is on it: ${row.title}`,
    body: 'Acknowledged on the team page. Reminders stop; the resolve-by time still stands. It is copied to GitHub on the next watcher run.',
    url: row.url, push: false,
  });
  send(res, 200, { ok: true });
});
