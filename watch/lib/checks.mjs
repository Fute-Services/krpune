/**
 * The checks. Each one returns { name, ran, findings, info }.
 *
 * `ran: false` means "could not tell" (network error, missing history). That
 * matters: an open alert is only closed as resolved when its check really ran
 * and found nothing. A check that failed to run never closes anything.
 *
 * Text in a finding must not contain "now" or the time of this run. The same
 * problem has to produce the same text on every run, otherwise every run would
 * look like an update.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { milestoneStatus, prettyDate, plural, ymdInZone } from './deadline.mjs';
import { zonedIso } from './accountability.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const short = (sha) => (sha ?? '').slice(0, 7);
const firstLine = (s) => (s ?? '').split('\n')[0].slice(0, 80);

export function prettyTime(iso, timeZone) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(new Date(iso));
}

export function prettyBytes(n) {
  if (n < 1024) return `${n} bytes`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

// ---------------------------------------------------------------- site -----

async function probe(url, rule, timeoutMs) {
  const started = Date.now();
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      headers: { 'User-Agent': 'project-watch', 'Cache-Control': 'no-cache' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = await res.text();
    const ms = Date.now() - started;
    if (res.status !== 200) return { ok: false, ms, reason: `HTTP ${res.status}` };
    const type = res.headers.get('content-type') ?? '';
    if (rule.contentType && !type.includes(rule.contentType)) {
      return { ok: false, ms, reason: `wrong content type (${type || 'none'})` };
    }
    if (rule.contains && !body.includes(rule.contains)) {
      return { ok: false, ms, reason: 'page loaded but the app markup is missing' };
    }
    return { ok: true, ms };
  } catch (err) {
    return { ok: false, ms: Date.now() - started, reason: err.name === 'TimeoutError' ? 'timed out' : 'no response' };
  }
}

export async function checkSite(cfg) {
  const s = cfg.site;
  const failing = [];
  let slowest = 0;
  let homeDown = false;

  for (const rule of s.paths) {
    const url = cfg.siteUrl + rule.path;
    let best = null;
    // One bad sample is not an outage. Only report what fails every attempt.
    for (let i = 0; i < s.attempts; i++) {
      const r = await probe(url, rule, s.timeoutMs);
      if (r.ok && (!best || !best.ok || r.ms < best.ms)) best = r;
      else if (!best) best = r;
      if (r.ok && r.ms <= s.slowMs) break;
      if (i < s.attempts - 1) await sleep(s.retryDelayMs);
    }
    if (!best.ok) {
      failing.push({ path: rule.path, reason: best.reason });
      if (rule.path === '/') homeDown = true;
    } else {
      slowest = Math.max(slowest, best.ms);
    }
  }

  const findings = [];
  if (failing.length) {
    const list = failing.map((f) => `${f.path} (${f.reason})`).join(', ');
    findings.push({
      check: 'site', key: 'site-down', level: 'critical',
      title: homeDown ? 'The live site is not loading' : 'Part of the live site is not loading',
      what: `${cfg.siteUrl} failed ${s.attempts} checks in a row: ${list}.` +
        (homeDown ? ' Visitors cannot open the app.' : ' The app may not install or work offline.'),
      todo: 'Open the site, then check the latest deployment in Vercel. If the last deploy broke it, roll back to the previous one.',
      impact: homeDown
        ? 'Visitors and the client cannot open the site, so no demo or handover can go ahead while it is down.'
        : 'The app cannot be installed or used offline at the sales kiosk.',
      owner: 'Web developer',
      url: cfg.siteUrl,
    });
  } else if (slowest > s.slowMs) {
    findings.push({
      check: 'site', key: 'site-slow', level: 'action',
      title: 'The live site is slow',
      what: `${cfg.siteUrl} answered, but took more than ${Math.round(s.slowMs / 1000)} seconds on ${s.attempts} tries in a row.`,
      todo: 'Check Vercel status and the size of the last deploy.',
      impact: 'Visitors wait on every page, and a client demo looks broken.',
      owner: 'Web developer',
      url: cfg.siteUrl,
    });
  }
  return { name: 'site', ran: true, findings, info: { homeDown, slowestMs: slowest } };
}

// --------------------------------------------------------------- media -----

/** @returns {null|'missing'|'pointer'|'mismatch'} */
export function classifyMedia({ expected, status, size, ext, exact, cfg }) {
  if (status !== 200) return 'missing';
  if (size == null) return null; // server did not say; cannot judge
  // A Git LFS pointer is ~134 bytes and is served as a perfectly healthy 200.
  if (size <= cfg.pointerMaxBytes && expected > 100 * 1024) return 'pointer';
  if (exact && cfg.exactTypes.includes(ext) && size !== expected) return 'mismatch';
  return null;
}

async function remoteSize(url) {
  const opts = { headers: { 'User-Agent': 'project-watch' }, signal: AbortSignal.timeout(20000) };
  const head = await fetch(url, { ...opts, method: 'HEAD' });
  const len = head.headers.get('content-length');
  if (head.status !== 200 || len != null) return { status: head.status, size: len == null ? null : Number(len) };
  // No Content-Length on HEAD: ask for one byte and read the total from Content-Range.
  const ranged = await fetch(url, { ...opts, headers: { ...opts.headers, Range: 'bytes=0-0' } });
  await ranged.arrayBuffer();
  const m = /\/(\d+)\s*$/.exec(ranged.headers.get('content-range') ?? '');
  return { status: ranged.status === 206 ? 200 : ranged.status, size: m ? Number(m[1]) : null };
}

export async function checkMedia(cfg, { root, liveSha, headSha }) {
  const manifest = JSON.parse(readFileSync(path.resolve(root, cfg.media.manifest), 'utf8'));
  // Sizes can only be compared exactly when the live site was built from the
  // same commit as the manifest we are reading. While a deploy is in flight
  // only the "tiny pointer file" rule is safe.
  const exact = Boolean(liveSha && headSha && liveSha === headSha);
  const bad = [];
  let unknown = 0;
  const queue = [...manifest.files];

  async function worker() {
    for (let f = queue.shift(); f; f = queue.shift()) {
      const url = cfg.siteUrl + f.url.split('/').map(encodeURIComponent).join('/');
      let r;
      try {
        r = await remoteSize(url);
      } catch {
        try { r = await remoteSize(url); } catch { unknown++; continue; }
      }
      const ext = f.url.split('.').pop().toLowerCase();
      const problem = classifyMedia({ expected: f.bytes, status: r.status, size: r.size, ext, exact, cfg: cfg.media });
      if (problem) bad.push({ url: f.url, problem, size: r.size, status: r.status, expected: f.bytes });
    }
  }
  await Promise.all(Array.from({ length: cfg.media.concurrency }, worker));

  // If most requests failed outright this is a network problem, not a finding.
  if (unknown > manifest.files.length / 2) {
    return { name: 'media', ran: false, findings: [], info: { reason: 'could not reach most media files' } };
  }

  const findings = [];
  if (bad.length) {
    bad.sort((a, b) => b.expected - a.expected);
    const describe = (b) => {
      const name = b.url.split('/').pop();
      if (b.problem === 'missing') return `${name} is missing (HTTP ${b.status})`;
      return `${name} is ${prettyBytes(b.size)}, it should be ${prettyBytes(b.expected)}`;
    };
    const shown = bad.slice(0, 5).map(describe).join('; ');
    const more = bad.length > 5 ? `; and ${bad.length - 5} more` : '';
    const pointer = bad.some((b) => b.problem === 'pointer');
    findings.push({
      check: 'media', key: 'media-broken', level: 'critical',
      title: `${plural(bad.length, 'media file')} on the live site ${bad.length === 1 ? 'is' : 'are'} broken`,
      what: `${shown}${more}. Visitors see a blank video or image, and the offline download saves the broken file.`,
      todo: pointer
        ? 'The deploy shipped Git LFS pointer files instead of the real videos. Redeploy from GitHub (not the Vercel CLI) and check the "Git LFS" step in the build log.'
        : 'Redeploy from GitHub and check that the build regenerated the media manifest.',
      impact: 'The site is not presentable to the client until the media is fixed.',
      owner: 'Web developer',
      url: cfg.siteUrl + bad[0].url,
    });
  }
  return { name: 'media', ran: true, findings, info: { checked: manifest.files.length, bad: bad.length, exact } };
}

// -------------------------------------------------------------- deploy -----

export async function checkDeploy(cfg, gh, now) {
  const env = encodeURIComponent(cfg.deploy.environment);
  const deployments = await gh.get(`/deployments?environment=${env}&per_page=5`);
  const head = await gh.get(`/commits/${cfg.defaultBranch}`);
  const headSha = head.sha;
  const info = { headSha, liveSha: null, recent: [] };
  if (!deployments.length) return { name: 'deploy', ran: true, findings: [], info };

  let latest = null;
  for (const d of deployments.slice(0, 4)) {
    const statuses = await gh.get(`/deployments/${d.id}/statuses?per_page=10`);
    const entry = {
      sha: d.sha, createdAt: d.created_at,
      state: statuses[0]?.state ?? 'pending',
      succeeded: statuses.some((s) => s.state === 'success'),
      url: statuses[0]?.log_url || statuses[0]?.target_url || null,
    };
    info.recent.push(entry);
    if (!latest) latest = entry;
    if (!info.liveSha && entry.succeeded) info.liveSha = d.sha;
    if (info.liveSha) break;
  }

  const findings = [];
  const tz = cfg.timezone;
  if (['failure', 'error'].includes(latest.state)) {
    findings.push({
      check: 'deploy', key: 'deploy-failed', level: 'critical',
      title: 'The latest production deploy failed',
      what: `The deploy of commit ${short(latest.sha)} started on ${prettyTime(latest.createdAt, tz)} and failed.` +
        (info.liveSha ? ` The live site is still on the older version ${short(info.liveSha)}, so the new changes are not visible.` : ' Nothing new is live.'),
      todo: 'Open the Vercel build log, fix the error and push again.',
      impact: 'No finished work can reach the client until a deploy succeeds.',
      owner: 'Web developer',
      url: latest.url,
    });
  } else if (latest.state === 'success' && info.liveSha !== headSha) {
    const pushedAt = head.commit.committer.date;
    const ageMin = (now - new Date(pushedAt)) / 60000;
    if (ageMin > cfg.deploy.notLiveAfterMinutes) {
      findings.push({
        check: 'deploy', key: 'deploy-behind', level: 'action',
        title: 'The latest changes are not live',
        what: `Commit ${short(headSha)} ("${firstLine(head.commit.message)}") was pushed to ${cfg.defaultBranch} on ${prettyTime(pushedAt, tz)}, but the live site is still on ${short(info.liveSha)}. No deploy was started for it.`,
        todo: 'Check in Vercel why no deploy started, or redeploy by hand.',
        impact: 'Work counted as done is not visible to the client.',
        owner: 'Web developer',
        url: `https://github.com/${cfg.repo}/commit/${headSha}`,
      });
    }
  }
  return { name: 'deploy', ran: true, findings, info };
}

// ------------------------------------------------------------------ ci -----

export async function checkCi(cfg, gh) {
  const data = await gh.get(
    `/actions/workflows/${cfg.ci.workflow}/runs?branch=${cfg.defaultBranch}&status=completed&per_page=1`,
  );
  const run = data.workflow_runs?.[0];
  const findings = [];
  if (run && ['failure', 'timed_out', 'startup_failure'].includes(run.conclusion)) {
    findings.push({
      check: 'ci', key: 'ci-failed', level: 'action',
      title: `"${run.name}" is failing on ${cfg.defaultBranch}`,
      what: `The checks failed for commit ${short(run.head_sha)} ("${firstLine(run.head_commit?.message)}"). Typecheck, lint, build or the build verification did not pass.`,
      todo: 'Open the failed run, fix the first error and push. Until then a broken build can reach the live site.',
      impact: 'Every change after this one ships unchecked, so a broken build can reach the client.',
      owner: 'Web developer',
      url: run.html_url,
    });
  }
  return { name: 'ci', ran: true, findings, info: { conclusion: run?.conclusion ?? null } };
}

// ---------------------------------------------------------------- sync -----

/** Parses `git log --name-only --format=@@%H|%ct`. Newest commit first. */
export function parseGitLog(text) {
  const commits = [];
  let cur = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('@@')) {
      const [sha, ts] = line.slice(2).split('|');
      cur = { sha, ts: Number(ts), files: [] };
      commits.push(cur);
    } else if (line && cur) {
      cur.files.push(line);
    }
  }
  return commits;
}

/**
 * Files changed on one side since the baseline whose twin on the other side
 * was not changed at the same time or later.
 */
export function findBehind({ commits, a, b, ignore = [], exists }) {
  // Walk oldest to newest and remember, per file, which side is waiting for
  // the other. A change on the waiting side is taken as the catch-up, so
  // "web changed, then desktop changed" is in sync, while "web, desktop, web"
  // leaves desktop behind again.
  const ahead = {}; // rel -> 'a' | 'b' | null
  const ordered = [...commits].sort((x, y) => x.ts - y.ts);
  for (const c of ordered) {
    const touched = {};
    for (const file of c.files) {
      for (const [side, dir] of [['a', a], ['b', b]]) {
        if (file.startsWith(dir + '/')) (touched[file.slice(dir.length + 1)] ??= new Set()).add(side);
      }
    }
    for (const [rel, sides] of Object.entries(touched)) {
      if (sides.size === 2) ahead[rel] = null; // both copies in one commit
      else {
        const side = [...sides][0];
        ahead[rel] = ahead[rel] && ahead[rel] !== side ? null : side;
      }
    }
  }
  const dirs = { a, b };
  const out = [];
  for (const [rel, side] of Object.entries(ahead)) {
    if (!side || ignore.some((p) => rel.startsWith(p))) continue;
    const other = side === 'a' ? 'b' : 'a';
    if (!exists(`${dirs[side]}/${rel}`) || !exists(`${dirs[other]}/${rel}`)) continue;
    out.push({ file: rel, changedIn: dirs[side], behind: dirs[other] });
  }
  return out.sort((x, y) => x.file.localeCompare(y.file));
}

export function checkSync(cfg, { root }) {
  const s = cfg.sync;
  let text;
  try {
    text = execFileSync(
      'git', ['log', '--name-only', '--format=@@%H|%ct', `${s.baseline}..HEAD`, '--', s.a, s.b],
      { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] },
    );
  } catch (err) {
    // Shallow clone, or the baseline commit is not in this history.
    return { name: 'sync', ran: false, findings: [], info: { reason: firstLine(String(err.stderr || err.message)) } };
  }
  // Ask git which files exist rather than the disk: the workflow uses a sparse
  // checkout, so most of the tree is not on disk at all.
  const tracked = new Set(
    execFileSync('git', ['ls-tree', '-r', '--name-only', 'HEAD', '--', s.a, s.b],
      { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).split('\n').map((l) => l.trim()),
  );
  const behind = findBehind({
    commits: parseGitLog(text), a: s.a, b: s.b, ignore: s.ignore,
    exists: (p) => tracked.has(p),
  });
  const findings = [];
  if (behind.length) {
    const groups = {};
    for (const x of behind) (groups[x.behind] ??= []).push(x.file);
    const parts = Object.entries(groups).map(([dir, files]) => {
      const shown = files.slice(0, 6).join(', ');
      return `${dir} is behind on ${plural(files.length, 'file')}: ${shown}${files.length > 6 ? `, and ${files.length - 6} more` : ''}`;
    });
    findings.push({
      check: 'sync', key: 'sync-behind', level: 'action',
      title: 'The web and desktop copies are out of sync',
      what: `${parts.join('. ')}. These files exist in both apps, and only one copy was changed.`,
      todo: 'Apply the same change to the other copy. If a file is meant to differ, add it to "sync.ignore" in watch/watch.config.json.',
      impact: 'The Windows kiosk app would ship without these changes, so the two deliverables differ.',
      owner: 'Web developer',
      url: `https://github.com/${cfg.repo}/commits/${cfg.defaultBranch}`,
    });
  }
  return { name: 'sync', ran: true, findings, info: { behind: behind.length } };
}

// ----------------------------------------------------------- deadlines -----

export async function checkDeadlines(cfg, gh, now) {
  const todayYmd = ymdInZone(now, cfg.timezone);
  const milestones = await gh.get('/milestones?state=open&per_page=100');
  const findings = [];
  const rows = [];
  let undated = 0;

  for (const m of milestones) {
    if (!m.due_on) { undated++; continue; }
    const dueYmd = m.due_on.slice(0, 10);
    const all = await gh.get(`/issues?milestone=${m.number}&state=open&per_page=100`);
    const issues = all.filter((i) => !i.pull_request && !i.labels.some((l) => l.name === 'project-watch'));
    const st = milestoneStatus({ todayYmd, dueYmd, issues, cfg: cfg.deadlines });
    rows.push({ number: m.number, title: m.title, dueYmd, url: m.html_url, open: issues.length, ...st });
    if (st.status !== 'slip' && st.status !== 'risk') continue;

    const due = prettyDate(dueYmd);
    const tasks = issues.slice(0, 5).map((i) => `#${i.number} ${firstLine(i.title)}`).join('; ');
    const more = issues.length > 5 ? `; and ${issues.length - 5} more` : '';
    const logins = Object.keys(st.byOwner).filter((o) => o !== 'unassigned');
    const base = {
      check: 'deadlines', key: `milestone:${m.number}`, level: 'action', url: m.html_url,
      owner: 'Milestone task owners',
      // The people with open tasks in it. With nobody assigned, the lead owns it.
      ownerLogins: logins.length ? logins : [cfg.people?.lead || cfg.people?.assignees?.[0]].filter(Boolean),
      // A milestone has to be back on track by its own due date.
      resolveBy: zonedIso(dueYmd, ...(cfg.resolveWithin?.endOfDay ?? '18:00').split(':').map(Number), cfg.timezone),
    };

    if (st.daysLeft < 0) {
      findings.push({
        ...base, title: `"${m.title}" is overdue`,
        what: `"${m.title}" was due on ${due}. It is ${plural(-st.daysLeft, 'working day')} overdue and ${plural(issues.length, 'task')} are still open.`,
        todo: `Finish these, or agree a new date and update the milestone: ${tasks}${more}.`,
        impact: `The deadline of ${due} is already missed. Every open task adds to the delay.`,
        escalate: true,
      });
    } else if (st.status === 'slip') {
      findings.push({
        ...base, title: `"${m.title}" will miss its deadline`,
        what: `"${m.title}" is due on ${due}. ${plural(st.daysLeft, 'working day')} left, but ${plural(st.work, 'day')} of work still open across ${plural(issues.length, 'task')}.`,
        todo: `Finish, hand over or move these: ${tasks}${more}.`,
        impact: `If nothing changes, it will be late by ${plural(-st.slack, 'working day')}.`,
        escalate: true,
      });
    } else {
      findings.push({
        ...base, title: `"${m.title}" is at risk`,
        what: `"${m.title}" is due on ${due}. ${plural(st.daysLeft, 'working day')} left and ${plural(st.work, 'day')} of work still open across ${plural(issues.length, 'task')}.`,
        todo: `Start these now: ${tasks}${more}.`,
        impact: st.slack === 0
          ? 'There is no spare day. Any delay from today moves the deadline.'
          : `Only ${plural(st.slack, 'spare day')}. One more delay moves the deadline.`,
      });
    }
  }

  rows.sort((x, y) => x.dueYmd.localeCompare(y.dueYmd));
  // The milestone a live problem threatens: the nearest one that still has work.
  const next = rows.find((r) => r.open > 0) ?? null;
  return { name: 'deadlines', ran: true, findings, info: { milestones: rows, undated, next } };
}

// ---------------------------------------------------------------- keys -----

/** Daily. Only checks the keys that were given to the watcher as secrets. */
export async function checkKeys(env = process.env) {
  const findings = [];
  let checked = 0;
  const opts = { signal: AbortSignal.timeout(15000) };

  if (env.GROQ_API_KEY) {
    checked++;
    const res = await fetch('https://api.groq.com/openai/v1/models', {
      ...opts, headers: { Authorization: `Bearer ${env.GROQ_API_KEY}` },
    });
    if (res.status === 401 || res.status === 403) {
      findings.push({
        check: 'keys', key: 'key:groq', level: 'action',
        title: 'The Groq key is being rejected',
        what: `Groq answered HTTP ${res.status} for the key the watcher was given. If the live site uses the same key, the project guide cannot answer or hear visitors.`,
        todo: 'Create a new key in the Groq console, set VITE_GROQ_API_KEY in Vercel and redeploy. Update the WATCH_GROQ_API_KEY secret too.',
        impact: 'The project guide at the kiosk stops answering visitors.',
        owner: 'Web developer', url: 'https://console.groq.com/keys',
      });
    }
  }
  if (env.ELEVENLABS_API_KEY) {
    checked++;
    const res = await fetch('https://api.elevenlabs.io/v1/user', {
      ...opts, headers: { 'xi-api-key': env.ELEVENLABS_API_KEY },
    });
    const body = await res.json().catch(() => null);
    // Only an explicit "invalid key" counts. A scoped key can get 401 on this
    // endpoint for lack of permission, which is not a problem with the key.
    if (res.status === 401 && body?.detail?.status === 'invalid_api_key') {
      findings.push({
        check: 'keys', key: 'key:elevenlabs', level: 'action',
        title: 'The ElevenLabs key is being rejected',
        what: 'ElevenLabs says the key the watcher was given is invalid. If the live site uses the same key, the guide falls back to the robotic browser voice.',
        todo: 'Create a new key in ElevenLabs, set VITE_ELEVENLABS_API_KEY in Vercel and redeploy. Update the WATCH_ELEVENLABS_API_KEY secret too.',
        impact: 'The project guide speaks with a robotic voice in front of visitors.',
        owner: 'Web developer', url: 'https://elevenlabs.io/app/settings/api-keys',
      });
    }
  }
  return { name: 'keys', ran: checked > 0, findings, info: { checked } };
}
