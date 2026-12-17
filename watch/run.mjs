#!/usr/bin/env node
/**
 * Project Watch - looks at the live site, the deploys, the checks, the two
 * app copies and the deadlines, then tells people what needs doing.
 *
 *   node watch/run.mjs              run the checks, open/update/close alerts
 *   node watch/run.mjs digest       the same, plus the daily summary
 *   node watch/run.mjs drill        the same, plus a practice alert (see lib/drill.mjs)
 *   node watch/run.mjs --dry-run    print what would happen, change nothing
 *
 * See watch/README.md.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGitHub } from './lib/github.mjs';
import { checkSite, checkMedia, checkDeploy, checkCi, checkSync, checkDeadlines, checkKeys } from './lib/checks.mjs';
import { reconcile, postDigest, parseState } from './lib/threads.mjs';
import { reword, nudge, LEVEL_LABEL } from './lib/message.mjs';
import { createTelegram, shouldPush, createServerNotifier, createStateClient, toServerEvent } from './lib/notify.mjs';
import { hourInZone, ymdInZone, prettyDate, plural } from './lib/deadline.mjs';
import { deliveryImpact, prettyDateTime } from './lib/accountability.mjs';
import { syncMilestones } from './lib/milestones.mjs';
import { drillCheck, DRILL_LABEL } from './lib/drill.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const log = console.log;

// WATCH_CONFIG lets the same code watch another project, or a test config.
const cfg = JSON.parse(readFileSync(process.env.WATCH_CONFIG || path.join(here, 'watch.config.json'), 'utf8'));
const now = new Date();
const gh = createGitHub({ repo: cfg.repo, token: process.env.GITHUB_TOKEN, dryRun, log });
const telegram = createTelegram({ dryRun, log });
// The team server (bell, web push, WhatsApp). Defaults to this site's /api.
const serverUrl = process.env.WATCH_NOTIFY_URL || `${cfg.siteUrl}/api/watch/event`;
const server = createServerNotifier({ url: serverUrl, dryRun, log });
const teamState = createStateClient({ url: serverUrl, dryRun, log });
const chat = process.env.TELEGRAM_CHAT_ID;
const leadChat = process.env.TELEGRAM_LEAD_CHAT_ID || chat;

async function attempt(name, fn) {
  try {
    const r = await fn();
    log(`${r.ran ? 'ok  ' : 'skip'} ${name}: ${r.ran ? plural(r.findings.length, 'finding') : r.info?.reason ?? 'could not run'}`);
    return r;
  } catch (err) {
    log(`FAIL ${name}: ${err.message}`);
    return { name, ran: false, findings: [], info: { reason: err.message }, failed: true };
  }
}

// GitHub often starts or drops scheduled runs hours late, so the digest has no
// cron of its own: the first run after digestAt each day posts it, unless one
// is already on the digest issue for today. `digest` on the command line forces it.
async function digestDue() {
  const [h, m] = (cfg.notify.digestAt ?? '09:30').split(':').map(Number);
  const hm = new Intl.DateTimeFormat('en-GB', { timeZone: cfg.timezone, hour: '2-digit', minute: '2-digit', hour12: false })
    .format(now).split(':').map(Number);
  if ((hm[0] % 24) * 60 + hm[1] < h * 60 + m) return false;
  try {
    const [issue] = await gh.get('/issues?labels=watch:digest&state=open&per_page=1');
    if (!issue) return true;
    const since = new Date(now.getTime() - 26 * 3600e3).toISOString();
    const comments = await gh.get(`/issues/${issue.number}/comments?since=${since}&per_page=100`);
    const today = ymdInZone(now, cfg.timezone);
    return !comments.some((c) => /Daily (digest|summary)/.test(c.body ?? '') && ymdInZone(new Date(c.created_at), cfg.timezone) === today);
  } catch (err) {
    log(`skip digest: could not tell if today's was posted (${err.message})`);
    return false;
  }
}
const digest = args.includes('digest') || await digestDue();

log(`Project Watch - ${cfg.project} - ${now.toISOString()}${dryRun ? ' (dry run)' : ''}${digest ? ' (digest)' : ''}`);

// Deploy first: it tells the media check which commit is live.
const deploy = await attempt('deploy', () => checkDeploy(cfg, gh, now));
const site = await attempt('site', () => checkSite(cfg));
const media = site.info?.homeDown
  // The site-down alert already covers this. Do not pile a second one on top,
  // and do not close an open media alert on the strength of a dead site.
  ? { name: 'media', ran: false, findings: [], info: { reason: 'skipped, the site is down' } }
  : await attempt('media', () => checkMedia(cfg, { root, liveSha: deploy.info?.liveSha, headSha: deploy.info?.headSha }));
if (site.info?.homeDown) log('skip media: the site is down');
const ci = await attempt('ci', () => checkCi(cfg, gh));
const sync = await attempt('sync', async () => checkSync(cfg, { root }));
// The committed dates in the config go to GitHub first, so the deadline check reads them.
const milestones = await attempt('milestones', () => syncMilestones(cfg, gh, log));
const deadlines = await attempt('deadlines', () => checkDeadlines(cfg, gh, now));
const drillIssue = await gh.get(`/issues?state=open&labels=${encodeURIComponent(DRILL_LABEL)}&per_page=1`).then((l) => l[0] ?? null, () => null);
const drill = drillCheck(cfg, {
  start: args.includes('drill'), openIssue: drillIssue, openedIso: parseState(drillIssue?.body)?.opened, now,
});
if (drill.ran) log(`ok   drill: ${drill.findings.length ? 'running' : 'finished'}`);
const results = [deploy, site, media, ci, sync, milestones, deadlines, drill];
if (digest) results.push(await attempt('keys', () => checkKeys()));

const findings = results.flatMap((r) => r.findings);

// Every alert says what it does to delivery. A live problem puts the nearest
// milestone at risk straight away.
const next = deadlines.info?.next;
for (const f of findings) f.impact = deliveryImpact(f, next);

const { events, snapshot, digestThread, ensureLabels } = await reconcile({
  gh, cfg, findings, results, now, log,
  morning: digest,
  externalAcks: await teamState.acks(cfg.project),
  compose: (f) => reword(f, cfg, { log }),
});

// ---- push ------------------------------------------------------------------
const hour = hourInZone(now, cfg.timezone);
const quiet = cfg.notify.quietHours;
for (const e of events) {
  // Follow-ups speak to a person by name; the AI writes it when a key is set.
  if (e.type === 'reminder' || e.type === 'escalated' || e.type === 'overdue') e.note = await nudge(e, cfg, { log });
  if (e.type === 'opened' || e.type === 'updated') {
    if (shouldPush(e.finding.level, hour, quiet)) await telegram.send(chat, `${e.text}\n${e.url}`);
  } else if (e.type === 'reminder') {
    await telegram.send(chat, `${cfg.project} - STILL NOT FIXED (${e.openFor})\n${e.finding.title}\n\n${e.note}\n${e.url}`);
  } else if (e.type === 'escalated') {
    await telegram.send(leadChat, `${cfg.project} - NO RESPONSE for ${e.openFor}\n${e.finding.title}\n\n${e.note}\n${e.url}`);
  } else if (e.type === 'overdue') {
    await telegram.send(leadChat, `${cfg.project} - OVERDUE\n${e.finding.title}\n\n${e.note}\n${e.url}`);
  } else if (e.type === 'resolved') {
    if (shouldPush(e.level, hour, quiet)) await telegram.send(chat, `${cfg.project} - Resolved\n${e.title}\nIt was open for ${e.openFor}.\n${e.url}`);
  }
  // Reminders and escalations always push: critical ones are what they are
  // for, and an action item's reminder comes in the morning. Everything else
  // follows the quiet-hours rule.
  const level = e.finding?.level ?? e.level;
  const push = e.type === 'acknowledged' ? false
    : e.type === 'reminder' || e.type === 'escalated' || shouldPush(level, hour, quiet);
  await server.send(toServerEvent(e, cfg, push));
}

// ---- digest ----------------------------------------------------------------
if (digest) {
  const lines = [`${cfg.project} - Daily summary, ${prettyDate(ymdInZone(now, cfg.timezone))}`, ''];

  // One line per item, "STATUS: title. Owner: ... Due ... Ack." The email
  // (api/_lib/email.js) lays these lines out as cards, so keep the shape.
  lines.push('Needs attention:');
  if (!snapshot.length) lines.push('- Nothing. All checks pass.');
  const rank = (s) => (s.overdue ? 0 : s.level === 'critical' ? 1 : 2);
  for (const s of [...snapshot].sort((a, b) => rank(a) - rank(b))) {
    const status = s.overdue ? 'OVERDUE' : LEVEL_LABEL[s.level];
    const due = s.resolveBy ? ` ${s.overdue ? 'Was due' : 'Due'} ${prettyDateTime(s.resolveBy, cfg.timezone)}.` : '';
    const ack = s.ackBy ? ` ${s.ackBy} is on it.` : ' Not acknowledged yet.';
    lines.push(`- ${status}: ${s.title}. Owner: ${s.owner || 'not set'}.${due}${ack}`);
  }

  lines.push('', 'Delivery dates:');
  const ms = deadlines.info?.milestones ?? [];
  if (!deadlines.ran) lines.push('- Could not read milestones today.');
  else if (!ms.length) lines.push('- No delivery dates have been set yet, so deadline risk cannot be measured.');
  for (const m of ms) {
    const state =
      m.status === 'done' ? 'no open tasks'
      : m.daysLeft < 0 ? `OVERDUE by ${plural(-m.daysLeft, 'working day')}`
      : m.status === 'slip' ? `will be late by ${plural(-m.slack, 'working day')}`
      : m.status === 'risk' ? `at risk, ${plural(m.slack, 'spare day')}`
      : `on track, ${plural(m.slack, 'spare day')}`;
    lines.push(`- "${m.title}" - due ${prettyDate(m.dueYmd)} - ${plural(m.open, 'task')} open - ${state}`);
  }
  if (deadlines.info?.undated) lines.push(`- ${plural(deadlines.info.undated, 'milestone')} without a due date (not tracked).`);

  lines.push('', 'Last 24 hours:');
  const since = new Date(now - 24 * 3600 * 1000).toISOString();
  try {
    const commits = await gh.get(`/commits?sha=${cfg.defaultBranch}&since=${since}&per_page=100`);
    lines.push(`- ${plural(commits.length, 'commit')} on ${cfg.defaultBranch}`);
  } catch { /* the digest is still useful without this line */ }
  if (deploy.ran) {
    const n = deploy.info.recent.filter((d) => d.createdAt >= since).length;
    lines.push(`- ${plural(n, 'production deploy')}; live version is ${(deploy.info.liveSha ?? 'unknown').slice(0, 7)}`);
  }
  if (site.ran && !site.info.homeDown) lines.push(`- Site is up (slowest check ${(site.info.slowestMs / 1000).toFixed(1)} s)`);
  if (media.ran) lines.push(`- ${media.info.checked} media files checked, ${media.info.bad} broken`);

  const skipped = results.filter((r) => !r.ran && r.name !== 'keys' && r.name !== 'drill').map((r) => r.name);
  if (skipped.length) lines.push('', `Could not run today: ${skipped.join(', ')}.`);

  const text = lines.join('\n');
  log('\n' + text + '\n');
  const issue = await postDigest({ gh, cfg, text, digestThread, ensureLabels, now });
  await telegram.send(chat, issue?.html_url && !issue.dryRun ? `${text}\n\n${issue.html_url}` : text);
  await server.send({
    project: cfg.project, key: 'digest', kind: 'digest', level: 'info',
    title: `Daily summary, ${prettyDate(ymdInZone(now, cfg.timezone))}`,
    body: lines.slice(2).join('\n'),
    url: issue?.html_url && !issue.dryRun ? issue.html_url : undefined,
    push: true,
  });
}

// ---- dashboard ---------------------------------------------------------------
await teamState.state({
  project: cfg.project,
  repo: cfg.repo,
  siteUrl: cfg.siteUrl,
  ranAt: now.toISOString(),
  trigger: process.env.GITHUB_EVENT_NAME ?? 'manual',
  checks: results.map((r) => ({ name: r.name, ran: r.ran, findings: r.findings.length, reason: r.ran ? null : r.info?.reason ?? null })),
  issues: snapshot,
  milestones: (deadlines.info?.milestones ?? []).map((m) => ({
    number: m.number, title: m.title, due: m.dueYmd, url: m.url, open: m.open,
    status: m.status === 'done' ? 'done' : m.daysLeft < 0 ? 'overdue' : m.status,
    slack: m.slack, daysLeft: m.daysLeft, work: m.work,
  })),
  milestonesConfigured: (cfg.milestones ?? []).length,
});

log(`Done: ${plural(findings.length, 'finding')}, ${plural(events.length, 'change')}.`);
for (const f of findings) log(`  [${f.level}] ${f.title}`);

// A red run in the Actions tab means the watcher itself is broken, which is
// worth knowing. One check failing to run is not that.
if (results.every((r) => !r.ran)) {
  log('Every check failed to run.');
  process.exit(1);
}
