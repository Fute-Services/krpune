// GET or POST /api/watch/tick   (Authorization: Bearer CRON_SECRET)
//
// Starts a Project Watch run now, through GitHub's workflow_dispatch.
//
// GitHub's own schedule is best-effort: "every 5 minutes" was observed to
// start only 1 to 4 times a day. Anything that can call a URL on a timer
// (Vercel Cron on a paid plan, cron-job.org, an uptime monitor) calls this
// every 5 minutes instead. The GitHub token stays here, on the server; the
// caller holds only CRON_SECRET, which can do nothing but start a watcher run.
//
//   GITHUB_DISPATCH_TOKEN  fine-grained token, "Actions: read and write" on the watched repositories
//   WATCH_REPOS            comma-separated, default Fute-Services/krpune
//   CRON_SECRET            shared with the caller (Vercel Cron sends it by itself)
import { sameSecret } from '../_lib/auth.js';
import { route, send, HttpError } from '../_lib/http.js';

export function watchedRepos(env = process.env) {
  return String(env.WATCH_REPOS || 'Fute-Services/krpune')
    .split(',').map((s) => s.trim()).filter((s) => /^[A-Za-z0-9][\w-]*\/[A-Za-z0-9_][\w.-]*$/.test(s));
}

export default route(['GET', 'POST'], async (req, res) => {
  const secret = process.env.CRON_SECRET;
  const token = process.env.GITHUB_DISPATCH_TOKEN;
  if (!secret || !token) throw new HttpError(503, 'CRON_SECRET and GITHUB_DISPATCH_TOKEN must be set.');
  const header = String(req.headers.authorization ?? '');
  if (!header.startsWith('Bearer ') || !sameSecret(header.slice(7), secret)) throw new HttpError(401, 'Bad cron secret.');

  const results = await Promise.all(watchedRepos().map(async (repo) => {
    const r = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/project-watch.yml/dispatches`, {
      method: 'POST',
      headers: {
        Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'project-watch-tick',
        Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ref: 'main', inputs: { mode: 'check' } }),
      signal: AbortSignal.timeout(15000),
    }).catch((err) => ({ ok: false, status: 0, statusText: err.name }));
    return { repo, ok: r.ok, status: r.status };
  }));
  send(res, results.every((r) => r.ok) ? 200 : 502, { results });
});
