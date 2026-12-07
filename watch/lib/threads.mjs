/**
 * One problem is one thread. The thread is a GitHub issue labelled
 * `project-watch`, so there is no database to run: GitHub stores it, emails the
 * people assigned to it, and gives everyone a place to reply.
 *
 * A small JSON marker hidden in the issue body remembers which problem the
 * issue belongs to and when people were last told about it.
 */
import { createHash } from 'node:crypto';
import { render, renderIssue } from './message.mjs';

export const LABEL = 'project-watch';
const NOTE = '<!-- project-watch-note -->'; // marks comments written by the watcher
const MARK = /<!-- project-watch (\{.*?\}) -->/s;

const LABELS = [
  [LABEL, '0e7c86', 'Opened by Project Watch'],
  ['watch:critical', 'b60205', 'Live problem, needs someone now'],
  ['watch:action', 'd93f0b', 'Needs doing, affects a deadline'],
  ['watch:ack', '0e8a16', 'Someone is on it: stops the reminders'],
  ['watch:digest', 'c5def5', 'Daily digest thread'],
];

export function parseState(body) {
  const m = MARK.exec(body ?? '');
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch { return null; }
}

export function withState(text, state) {
  return `${text}\n\n<!-- project-watch ${JSON.stringify(state)} -->`;
}

export function hashOf(f) {
  const parts = [f.level, f.title, f.what, f.todo, f.check === 'deadlines' ? f.impact ?? '' : ''];
  return createHash('sha1').update(JSON.stringify(parts)).digest('hex').slice(0, 12);
}

export function prettyDuration(ms) {
  const min = Math.max(1, Math.round(ms / 60000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
  return `${Math.floor(h / 24)} days`;
}

/** What to do about a critical thread that is still open. Pure. */
export function decide({ state, level, acked, nowMs, notify }) {
  if (level !== 'critical' || acked) return { remind: false, escalate: false };
  const sinceLast = nowMs - Date.parse(state.last);
  const sinceOpen = nowMs - Date.parse(state.opened);
  return {
    remind: sinceLast >= notify.criticalRepeatMinutes * 60000,
    escalate: !state.escalated && sinceOpen >= notify.escalateAfterMinutes * 60000,
  };
}

const FOOTER =
  '\n\n---\n_Opened by Project Watch. Reply on this issue, or add the `watch:ack` label, to stop the reminders. ' +
  'It closes by itself when the problem is fixed._';

export async function reconcile({ gh, cfg, findings, results, now, compose, log }) {
  const nowIso = now.toISOString();
  const nowMs = now.getTime();
  const events = [];
  const threads = {}; // key -> { number, url }
  const ran = new Set(results.filter((r) => r.ran).map((r) => r.name));

  const open = (await gh.get(`/issues?state=open&labels=${LABEL}&per_page=100`)).filter((i) => !i.pull_request);
  const byKey = new Map();
  for (const issue of open) {
    const state = parseState(issue.body);
    if (state?.key) byKey.set(state.key, { issue, state });
  }

  let labelsReady = false;
  async function ensureLabels() {
    if (labelsReady || gh.dryRun) return;
    labelsReady = true;
    for (const [name, color, description] of LABELS) {
      try { await gh.write('POST', '/labels', { name, color, description }, `create label ${name}`); }
      catch (err) { if (err.status !== 422) throw err; } // 422 = already there
    }
  }

  const lead = cfg.people.lead ? `@${cfg.people.lead}` : null;
  const comment = (number, text, what) =>
    gh.write('POST', `/issues/${number}/comments`, { body: `${text}\n\n${NOTE}` }, what);

  for (const f of findings) {
    const hash = hashOf(f);
    const existing = byKey.get(f.key);
    const levelLabel = `watch:${f.level}`;

    if (!existing) {
      const wording = await compose(f);
      const state = { key: f.key, check: f.check, level: f.level, hash, opened: nowIso, last: nowIso, escalated: false };
      let text = renderIssue(f, cfg, wording);
      if (f.escalate && lead) text += `\n\ncc ${lead}`;
      const payload = {
        title: `[Watch] ${f.title}`,
        body: withState(text + FOOTER, state),
        labels: [LABEL, levelLabel],
        assignees: cfg.people.assignees,
      };
      await ensureLabels();
      let issue;
      try {
        issue = await gh.write('POST', '/issues', payload, `open issue "${payload.title}"`);
      } catch (err) {
        if (err.status !== 422) throw err;
        // An assignee who is not a collaborator fails the whole request.
        issue = await gh.write('POST', '/issues', { ...payload, assignees: [] }, `open issue "${payload.title}"`);
      }
      threads[f.key] = { number: issue.number, url: issue.html_url };
      events.push({ type: 'opened', finding: f, url: issue.html_url, text: render(f, cfg, wording) });
      log(`  opened: ${f.title}`);
      continue;
    }

    const { issue, state } = existing;
    threads[f.key] = { number: issue.number, url: issue.html_url };

    if (state.hash !== hash) {
      const wording = await compose(f);
      const next = { ...state, level: f.level, hash, last: nowIso };
      const keep = issue.labels.map((l) => l.name).filter((n) => n !== 'watch:critical' && n !== 'watch:action');
      await gh.write('PATCH', `/issues/${issue.number}`, {
        title: `[Watch] ${f.title}`,
        body: withState(renderIssue(f, cfg, wording) + FOOTER, next),
        labels: [...keep, levelLabel],
      }, `update issue #${issue.number}`);
      await comment(issue.number, `**The situation changed.**\n\n${renderIssue(f, cfg, wording)}`, `comment the change on #${issue.number}`);
      events.push({ type: 'updated', finding: f, url: issue.html_url, text: render(f, cfg, wording) });
      log(`  updated: ${f.title}`);
      continue;
    }

    if (f.level !== 'critical') continue;

    let acked = issue.labels.some((l) => l.name === 'watch:ack');
    if (!acked && issue.comments > 0) {
      const comments = await gh.get(`/issues/${issue.number}/comments?per_page=100`);
      acked = comments.some((c) => !c.body.includes(NOTE));
    }
    const d = decide({ state, level: f.level, acked, nowMs, notify: cfg.notify });
    if (!d.remind && !d.escalate) continue;

    const openFor = prettyDuration(nowMs - Date.parse(state.opened));
    const next = { ...state, last: nowIso, escalated: state.escalated || d.escalate };
    let text = `**Still not fixed.** Open for ${openFor}. Reply here to say you are on it and stop these reminders.`;
    if (d.escalate) text += `\n\nNobody has responded in ${openFor}.${lead ? ` ${lead} please take a look.` : ''}`;
    await comment(issue.number, text, `remind on #${issue.number}`);
    await gh.write('PATCH', `/issues/${issue.number}`, { body: issue.body.replace(MARK, `<!-- project-watch ${JSON.stringify(next)} -->`) }, `save reminder time on #${issue.number}`);
    events.push({ type: d.escalate ? 'escalated' : 'reminder', finding: f, url: issue.html_url, openFor });
    log(`  ${d.escalate ? 'escalated' : 'reminded'}: ${f.title} (open ${openFor})`);
  }

  // Close what is no longer a problem, but only if its check really ran.
  const active = new Set(findings.map((f) => f.key));
  for (const [key, { issue, state }] of byKey) {
    if (active.has(key) || state.check === 'digest' || !ran.has(state.check)) continue;
    const openFor = prettyDuration(nowMs - Date.parse(state.opened));
    await comment(issue.number, `**Resolved.** The check passes again. This was open for ${openFor}.`, `comment resolved on #${issue.number}`);
    await gh.write('PATCH', `/issues/${issue.number}`, { state: 'closed', state_reason: 'completed' }, `close #${issue.number}`);
    events.push({ type: 'resolved', key, title: issue.title.replace(/^\[Watch\]\s*/, ''), level: state.level, url: issue.html_url, openFor });
    log(`  resolved: ${issue.title}`);
  }

  const digestThread = byKey.get('digest')?.issue ?? null;
  return { events, threads, digestThread, ensureLabels };
}

/** Posts the daily digest as a new comment on one long-lived issue. */
export async function postDigest({ gh, cfg, text, digestThread, ensureLabels, now }) {
  let issue = digestThread;
  if (!issue) {
    await ensureLabels();
    const state = { key: 'digest', check: 'digest', opened: now.toISOString() };
    const payload = {
      title: `[Watch] Daily digest - ${cfg.project}`,
      body: withState(
        'Project Watch posts one summary here every morning. Subscribe to this issue to get it by email.', state),
      labels: [LABEL, 'watch:digest'],
      assignees: cfg.people.assignees,
    };
    try {
      issue = await gh.write('POST', '/issues', payload, 'open the daily digest issue');
    } catch (err) {
      if (err.status !== 422) throw err;
      issue = await gh.write('POST', '/issues', { ...payload, assignees: [] }, 'open the daily digest issue');
    }
  }
  await gh.write('POST', `/issues/${issue.number}/comments`, { body: `${text}\n\n${NOTE}` }, 'post the daily digest');
  return issue;
}
