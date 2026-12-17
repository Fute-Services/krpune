/**
 * One problem is one thread. The thread is a GitHub issue labelled
 * `project-watch`, so GitHub stores it, emails the people assigned to it, and
 * gives everyone a place to reply.
 *
 * A small JSON marker hidden in the issue body remembers which problem the
 * issue belongs to, when it must be fixed by, who acknowledged it, and when
 * people were last told about it.
 *
 * The follow-up rules, for every alert:
 *   - it has an owner, an action, a resolve-by time and a delivery impact;
 *   - critical: repeats every `criticalRepeatMinutes` until acknowledged, and
 *     goes to the lead after `escalateAfterMinutes` with no acknowledgement;
 *   - action: one reminder each morning until acknowledged;
 *   - past its resolve-by time it is marked overdue and goes to the lead,
 *     acknowledged or not, and keeps getting the morning reminder;
 *   - it closes by itself when its check passes again.
 * Acknowledging is a reply on the issue, the `watch:ack` label, or
 * "I am on it" on the team page.
 */
import { createHash } from 'node:crypto';
import { render, renderIssue } from './message.mjs';
import { ownersOf, ownerLabel, ownerNames, personName, resolveByFor, prettyDateTime } from './accountability.mjs';
import { ymdInZone } from './deadline.mjs';
import { drillTimings, DRILL_LABEL } from './drill.mjs';

export const LABEL = 'project-watch';
const NOTE = '<!-- project-watch-note -->'; // marks comments written by the watcher
const MARK = /<!-- project-watch (\{.*?\}) -->/s;

const LABELS = [
  [LABEL, '0e7c86', 'Opened by Project Watch'],
  ['watch:critical', 'b60205', 'Live problem, needs someone now'],
  ['watch:action', 'd93f0b', 'Needs doing, affects a deadline'],
  ['watch:ack', '0e8a16', 'Someone is on it: stops the reminders'],
  ['watch:overdue', '5319e7', 'Past its resolve-by time: the lead has been told'],
  ['watch:digest', 'c5def5', 'Daily digest thread'],
  [DRILL_LABEL, 'fbca04', 'Practice alert, nothing is broken'],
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

/**
 * The follow-up due on an open, unchanged thread. Pure.
 * @returns {{ remind:boolean, escalate:boolean, overdue:boolean, morning:boolean }}
 */
export function followUp({ state, level, acked, nowMs, notify, morning, todayYmd, timeZone, dueBy }) {
  const crit = decide({ state, level, acked, nowMs, notify });
  const isOverdue = Boolean(dueBy) && nowMs > Date.parse(dueBy);
  const overdue = isOverdue && !state.overdueAt;
  // Action items: one reminder a morning, not on the day they opened. Once
  // overdue the reminder continues even when someone has acknowledged it.
  const morningRemind = level !== 'critical' && morning && (!acked || isOverdue) &&
    state.remindedYmd !== todayYmd && ymdInZone(new Date(state.opened), timeZone) !== todayYmd;
  return { remind: crit.remind, escalate: crit.escalate, overdue, morning: morningRemind };
}

const FOOTER =
  '\n\n---\n_Opened by Project Watch. Reply on this issue, add the `watch:ack` label, or tap "I am on it" on the team page, ' +
  'to acknowledge it and stop the reminders. It closes by itself when the problem is fixed._';

/**
 * @param externalAcks Map of issue number -> { by, at } from the team page.
 * @param morning      true on the first run after the digest time each day.
 */
export async function reconcile({ gh, cfg, findings, results, now, compose, log, morning = false, externalAcks = new Map() }) {
  const nowIso = now.toISOString();
  const nowMs = now.getTime();
  const todayYmd = ymdInZone(now, cfg.timezone);
  const events = [];
  const threads = {}; // key -> { number, url }
  const snapshot = []; // every open alert, for the team dashboard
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

  // Names, never GitHub logins: comments are read by management too. The
  // owners still hear about it, because the issue is assigned to them.
  const lead = personName(cfg.people.lead, cfg);
  const mention = (logins) => logins.map((l) => personName(l, cfg)).filter(Boolean).join(', ');
  const comment = (number, text, what) =>
    gh.write('POST', `/issues/${number}/comments`, { body: `${text}\n\n${NOTE}` }, what);

  function snap(issue, state, f) {
    snapshot.push({
      number: issue.number, url: issue.html_url, key: state.key, check: state.check,
      level: f?.level ?? state.level, title: f?.title ?? issue.title.replace(/^\[Watch\]\s*/, ''),
      owner: f?.ownerText ?? '', assignees: f ? ownersOf(f, cfg) : [],
      action: f?.todo ?? '', impact: f?.impact ?? '', what: f?.what ?? '',
      openedAt: state.opened, resolveBy: state.dueBy ?? null,
      ackBy: state.ack?.by ?? null, ackAt: state.ack?.at ?? null, ackSource: state.ack?.source ?? null,
      escalated: Boolean(state.escalated), overdue: Boolean(state.dueBy && nowMs > Date.parse(state.dueBy)),
      reminders: state.reminders ?? 0, lastReminderAt: state.lastReminderAt ?? null,
      drill: state.check === 'drill',
    });
  }

  /** Who acknowledged this thread, if anyone. Remembered in the state once found. */
  async function findAck(issue, state) {
    if (state.ack) return state.ack;
    const team = externalAcks.get(issue.number);
    if (team) return { by: team.by, at: team.at, source: 'team' };
    if (issue.comments > 0) {
      const comments = await gh.get(`/issues/${issue.number}/comments?per_page=100`);
      const reply = comments.find((c) => !c.body.includes(NOTE));
      if (reply) return { by: personName(reply.user?.login, cfg) ?? 'A team member', at: reply.created_at ?? nowIso, source: 'github' };
    }
    if (issue.labels.some((l) => l.name === 'watch:ack')) return { by: 'A team member', at: nowIso, source: 'github' };
    return null;
  }

  for (const f of findings) {
    const hash = hashOf(f);
    const existing = byKey.get(f.key);
    const levelLabel = `watch:${f.level}`;
    const owners = ownersOf(f, cfg);
    f.ownerText = ownerLabel(f, cfg);

    if (!existing) {
      const dueBy = resolveByFor(f, nowIso, cfg);
      f.resolveByText = prettyDateTime(dueBy, cfg.timezone);
      const wording = await compose(f);
      const state = { key: f.key, check: f.check, level: f.level, hash, opened: nowIso, last: nowIso, escalated: false, dueBy };
      let text = renderIssue(f, cfg, wording);
      if (f.escalate && lead) text += `\n\ncc ${lead}`;
      const payload = {
        title: `[Watch] ${f.title}`,
        body: withState(text + FOOTER, state),
        labels: [LABEL, levelLabel, ...(f.drill ? [DRILL_LABEL] : [])],
        assignees: owners,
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
      events.push({ type: 'opened', finding: f, url: issue.html_url, text: render(f, cfg, wording), dueBy });
      snap({ ...issue, title: payload.title }, state, f);
      log(`  opened: ${f.title}`);
      continue;
    }

    const { issue } = existing;
    let state = existing.state;
    let body = issue.body;
    threads[f.key] = { number: issue.number, url: issue.html_url };
    const dueBy = f.resolveBy ?? state.dueBy ?? resolveByFor(f, state.opened, cfg);
    f.resolveByText = prettyDateTime(dueBy, cfg.timezone);

    // Acknowledgement, from any of the three places.
    const ack = await findAck(issue, state);
    const labelNames = issue.labels.map((l) => l.name);
    if (ack && !state.ack) {
      state = { ...state, ack };
      if (ack.source === 'team') {
        await comment(issue.number, `**Acknowledged** by ${ack.by} on the team page. Reminders stop; the resolve-by time (${f.resolveByText}) still stands.`, `record the acknowledgement on #${issue.number}`);
      } else {
        // The team server already announced acknowledgements made on the team page.
        events.push({ type: 'acknowledged', finding: f, url: issue.html_url, by: ack.by });
      }
      if (!labelNames.includes('watch:ack')) labelNames.push('watch:ack');
    }

    if (state.hash !== hash || state.dueBy !== dueBy) {
      const changed = state.hash !== hash;
      const wording = await compose(f);
      state = { ...state, level: f.level, hash, dueBy, ...(changed ? { last: nowIso } : {}) };
      const keep = labelNames.filter((n) => n !== 'watch:critical' && n !== 'watch:action');
      body = withState(renderIssue(f, cfg, wording) + FOOTER, state);
      await gh.write('PATCH', `/issues/${issue.number}`, {
        title: `[Watch] ${f.title}`, body, labels: [...keep, levelLabel],
      }, `update issue #${issue.number}`);
      if (changed) {
        await comment(issue.number, `**The situation changed.**\n\n${renderIssue(f, cfg, wording)}`, `comment the change on #${issue.number}`);
        events.push({ type: 'updated', finding: f, url: issue.html_url, text: render(f, cfg, wording), dueBy });
        log(`  updated: ${f.title}`);
        snap(issue, state, f);
        continue;
      }
    } else if (ack && !existing.state.ack) {
      body = body.replace(MARK, `<!-- project-watch ${JSON.stringify(state)} -->`);
      await gh.write('PATCH', `/issues/${issue.number}`, { labels: labelNames, body }, `mark #${issue.number} acknowledged`);
    }

    const notify = f.drill
      ? { criticalRepeatMinutes: drillTimings(cfg).repeatMinutes, escalateAfterMinutes: drillTimings(cfg).escalateAfterMinutes }
      : cfg.notify;
    const d = followUp({
      state, level: f.level, acked: Boolean(ack), nowMs, notify, morning, todayYmd, timeZone: cfg.timezone, dueBy,
    });
    if (!d.remind && !d.escalate && !d.overdue && !d.morning) { snap(issue, state, f); continue; }

    const openFor = prettyDuration(nowMs - Date.parse(state.opened));
    const parts = [];
    const next = { ...state };
    if (d.overdue) {
      parts.push(`**Overdue.** This had to be fixed by ${f.resolveByText} and is still open after ${openFor}. ` +
        `Owner: ${mention(owners) || f.ownerText}.${lead ? ` ${lead} please follow up.` : ''}`);
      next.overdueAt = nowIso;
      events.push({ type: 'overdue', finding: f, url: issue.html_url, openFor, dueBy });
    }
    if (d.escalate) {
      parts.push(`**No response.** Nobody has acknowledged this in ${openFor}.${lead ? ` ${lead} please take a look.` : ''}`);
      next.escalated = true;
      events.push({ type: 'escalated', finding: f, url: issue.html_url, openFor });
    } else if (d.remind || d.morning) {
      parts.push(d.morning && ack
        ? `**Reminder.** Still open and past its resolve-by time (${f.resolveByText}). ${mention(owners)}`
        : `**Reminder: still not fixed.** Open for ${openFor}. Resolve by ${f.resolveByText}. ` +
          `Reply here or tap "I am on it" on the team page to acknowledge it. ${mention(owners)}`);
      events.push({ type: 'reminder', finding: f, url: issue.html_url, openFor });
    }
    if (d.remind || d.escalate || d.morning) {
      next.last = nowIso;
      next.lastReminderAt = nowIso;
      next.reminders = (state.reminders ?? 0) + 1;
    }
    if (d.morning) next.remindedYmd = todayYmd;

    await comment(issue.number, parts.join('\n\n').trim(), `follow up on #${issue.number}`);
    const labels = d.overdue && !labelNames.includes('watch:overdue') ? [...labelNames, 'watch:overdue'] : null;
    await gh.write('PATCH', `/issues/${issue.number}`, {
      body: body.replace(MARK, `<!-- project-watch ${JSON.stringify(next)} -->`),
      ...(labels ? { labels } : {}),
    }, `save follow-up on #${issue.number}`);
    snap(issue, next, f);
    log(`  ${events.slice(-1)[0].type}: ${f.title} (open ${openFor})`);
  }

  // Close what is no longer a problem, but only if its check really ran.
  const active = new Set(findings.map((f) => f.key));
  for (const [key, { issue, state }] of byKey) {
    if (active.has(key) || state.check === 'digest') continue;
    if (!ran.has(state.check)) { snap(issue, state, null); continue; } // still open, could not tell
    const openFor = prettyDuration(nowMs - Date.parse(state.opened));
    const late = state.dueBy && nowMs > Date.parse(state.dueBy)
      ? ` It was due by ${prettyDateTime(state.dueBy, cfg.timezone)}, so it was ${prettyDuration(nowMs - Date.parse(state.dueBy))} late.`
      : '';
    await comment(issue.number, `**Resolved.** The check passes again. This was open for ${openFor}.${late}`, `comment resolved on #${issue.number}`);
    await gh.write('PATCH', `/issues/${issue.number}`, { state: 'closed', state_reason: 'completed' }, `close #${issue.number}`);
    events.push({ type: 'resolved', key, title: issue.title.replace(/^\[Watch\]\s*/, ''), level: state.level, url: issue.html_url, openFor });
    log(`  resolved: ${issue.title}`);
  }

  const digestThread = byKey.get('digest')?.issue ?? null;
  return { events, threads, snapshot, digestThread, ensureLabels };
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
      assignees: [...new Set([...(cfg.people.assignees ?? []), ...(cfg.people.lead ? [cfg.people.lead] : [])])],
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
