/**
 * The life of one alert, end to end, against an in-memory stand-in for the
 * GitHub issues API: opened once, not repeated, reminded, escalated, silenced
 * by a reply, changed, and closed when the check passes again.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reconcile, postDigest, parseState } from '../lib/threads.mjs';

function fakeGitHub() {
  const issues = [];
  const comments = {};
  return {
    issues, comments, dryRun: false,
    async get(path) {
      let m;
      if (path.startsWith('/issues?')) return issues.filter((i) => i.state === 'open');
      if ((m = /^\/issues\/(\d+)\/comments/.exec(path))) return comments[m[1]] ?? [];
      throw new Error(`unexpected GET ${path}`);
    },
    async write(method, path, body) {
      let m;
      if (method === 'POST' && path === '/labels') return {};
      if (method === 'POST' && path === '/issues') {
        const issue = {
          number: issues.length + 1, state: 'open', comments: 0,
          title: body.title, body: body.body, assignees: body.assignees,
          labels: body.labels.map((name) => ({ name })),
        };
        issue.html_url = `https://example.test/issues/${issue.number}`;
        issues.push(issue);
        return issue;
      }
      if (method === 'POST' && (m = /^\/issues\/(\d+)\/comments$/.exec(path))) {
        (comments[m[1]] ??= []).push({ body: body.body });
        issues[m[1] - 1].comments++;
        return {};
      }
      if (method === 'PATCH' && (m = /^\/issues\/(\d+)$/.exec(path))) {
        const issue = issues[m[1] - 1];
        const { labels, ...rest } = body;
        Object.assign(issue, rest);
        if (labels) issue.labels = labels.map((name) => ({ name }));
        return issue;
      }
      throw new Error(`unexpected ${method} ${path}`);
    },
  };
}

const cfg = {
  project: 'KRC Pune',
  timezone: 'Asia/Kolkata',
  siteUrl: 'https://example.test',
  people: { assignees: ['dev'], lead: 'lead', owners: { 'Web developer': ['webdev'] }, names: { webdev: 'Ravi', lead: 'Anil' } },
  notify: { criticalRepeatMinutes: 30, escalateAfterMinutes: 60 },
  resolveWithin: { critical: { hours: 4 }, action: { workingDays: 2 }, endOfDay: '18:00' },
  deadlines: { workingDays: [1, 2, 3, 4, 5], holidays: [] },
};
const finding = (over = {}) => ({
  check: 'media', key: 'media-broken', level: 'critical',
  title: '1 media file on the live site is broken',
  what: 'walkthrough.mp4 is 134 bytes, it should be 100.0 MB.',
  todo: 'Redeploy.', owner: 'Web developer', ...over,
});
const t0 = Date.parse('2026-12-02T08:00:00Z');
const run = (gh, findings, minutes, ranChecks = ['media'], extra = {}) =>
  reconcile({
    gh, cfg, findings: findings.map((f) => ({ ...f })), now: new Date(t0 + minutes * 60000), log: () => {},
    results: ranChecks.map((name) => ({ name, ran: true })),
    compose: async () => ({}),
    ...extra,
  });
const types = (r) => r.events.map((e) => e.type);

test('an alert is opened once, reminded, escalated, silenced by a reply, and closed when fixed', async () => {
  const gh = fakeGitHub();

  assert.deepEqual(types(await run(gh, [finding()], 0)), ['opened']);
  assert.equal(gh.issues.length, 1);
  assert.deepEqual(gh.issues[0].labels.map((l) => l.name), ['project-watch', 'watch:critical']);
  // The owner role maps to named people, who are assigned.
  assert.deepEqual(gh.issues[0].assignees, ['webdev']);
  assert.equal(parseState(gh.issues[0].body).key, 'media-broken');
  // Every alert says who, what, by when and what it costs.
  assert.match(gh.issues[0].body, /\*\*Owner:\*\* Web developer \(Ravi\)/);
  assert.match(gh.issues[0].body, /\*\*Resolve by:\*\* 2 Dec 2026, 17:30/); // 08:00 UTC + 4 h, in IST
  assert.equal(parseState(gh.issues[0].body).dueBy, '2026-12-02T12:00:00.000Z');

  // Five minutes later the same problem is still there: say nothing.
  assert.deepEqual(types(await run(gh, [finding()], 5)), []);
  assert.equal(gh.issues.length, 1);

  assert.deepEqual(types(await run(gh, [finding()], 30)), ['reminder']);
  assert.deepEqual(types(await run(gh, [finding()], 35)), []); // not again 5 minutes later

  const escalated = await run(gh, [finding()], 65);
  assert.deepEqual(types(escalated), ['escalated']);
  assert.match(gh.comments[1].at(-1).body, /Anil please take a look/);
  assert.deepEqual(types(await run(gh, [finding()], 100)), ['reminder']); // escalates only once

  // Someone replies on the issue: that is an acknowledgement, and reminders stop.
  gh.comments[1].push({ body: 'on it', user: { login: 'webdev' }, created_at: '2026-12-02T09:50:00Z' });
  gh.issues[0].comments++;
  const acked = await run(gh, [finding()], 110);
  assert.deepEqual(types(acked), ['acknowledged']);
  assert.equal(acked.snapshot[0].ackBy, 'Ravi');
  assert.ok(gh.issues[0].labels.some((l) => l.name === 'watch:ack'));
  assert.deepEqual(types(await run(gh, [finding()], 200)), []);

  // The facts change: one update, on the same thread.
  const worse = finding({ title: '2 media files on the live site are broken', what: 'Two files are broken: 134 bytes and 120 bytes.' });
  assert.deepEqual(types(await run(gh, [worse], 210)), ['updated']);
  assert.equal(gh.issues.length, 1);
  assert.equal(gh.issues[0].title, '[Watch] 2 media files on the live site are broken');

  // Past the 4-hour resolve-by time it is overdue, acknowledged or not, and the lead is told once.
  const late = await run(gh, [worse], 245);
  assert.deepEqual(types(late), ['overdue']);
  assert.match(gh.comments[1].at(-1).body, /\*\*Overdue\.\*\*.*Ravi.*Anil please follow up/s);
  assert.ok(gh.issues[0].labels.some((l) => l.name === 'watch:overdue'));
  assert.equal(late.snapshot[0].overdue, true);
  assert.deepEqual(types(await run(gh, [worse], 250)), []);

  // Fixed.
  const fixed = await run(gh, [], 300);
  assert.deepEqual(types(fixed), ['resolved']);
  assert.equal(gh.issues[0].state, 'closed');
  assert.equal(fixed.events[0].openFor, '5 h');
  assert.match(gh.comments[1].at(-1).body, /1 h late/);
  assert.deepEqual(fixed.snapshot, []);
});

test('an alert is not closed when its check could not run', async () => {
  const gh = fakeGitHub();
  await run(gh, [finding()], 0);
  assert.deepEqual(types(await run(gh, [], 10, ['site', 'ci'])), []);
  assert.equal(gh.issues[0].state, 'open');
});

test('an action item is reminded once each morning until acknowledged, then escalated when overdue', async () => {
  const gh = fakeGitHub();
  // Opened Wed 2 Dec, 13:30 IST. Two working days: resolve by Fri 4 Dec, 18:00 IST.
  const f = finding({ check: 'ci', key: 'ci-failed', level: 'action' });
  assert.deepEqual(types(await run(gh, [f], 0, ['ci'])), ['opened']);
  assert.equal(parseState(gh.issues[0].body).dueBy, '2026-12-04T12:30:00.000Z');
  assert.deepEqual(types(await run(gh, [f], 600, ['ci'])), []); // no nagging during the day
  // Not the morning it opened.
  assert.deepEqual(types(await run(gh, [f], 60, ['ci'], { morning: true })), []);
  // Next morning (Thu 3 Dec, 10:00 IST): one reminder, not two.
  const thu = 22.5 * 60 + 60;
  assert.deepEqual(types(await run(gh, [f], thu, ['ci'], { morning: true })), ['reminder']);
  assert.deepEqual(types(await run(gh, [f], thu + 5, ['ci'], { morning: true })), []);
  // Someone taps "I am on it" on the team page: copied to GitHub, mornings go quiet.
  const acks = new Map([[1, { by: 'Asha', at: '2026-12-03T05:00:00Z' }]]);
  const ackRun = await run(gh, [f], thu + 10, ['ci'], { externalAcks: acks });
  assert.deepEqual(types(ackRun), []); // the team server announced it already
  assert.match(gh.comments[1].at(-1).body, /Acknowledged\*\* by Asha on the team page/);
  assert.ok(gh.issues[0].labels.some((l) => l.name === 'watch:ack'));
  assert.equal(ackRun.snapshot[0].ackSource, 'team');
  // Fri 4 Dec morning: acknowledged and not yet overdue, so nothing.
  assert.deepEqual(types(await run(gh, [f], thu + 24 * 60, ['ci'], { morning: true })), []);
  // Fri 4 Dec 19:00 IST: overdue, the lead is told.
  assert.deepEqual(types(await run(gh, [f], thu + 33 * 60, ['ci'])), ['overdue']);
  // Mon 7 Dec morning: overdue keeps the morning reminder even though acknowledged.
  assert.deepEqual(types(await run(gh, [f], thu + 4 * 24 * 60, ['ci'], { morning: true })), ['reminder']);
});

test('an alert opened before resolve-by dates existed gets one, without a new notification', async () => {
  const gh = fakeGitHub();
  const f = finding({ check: 'sync', key: 'sync-behind', level: 'action' });
  await run(gh, [f], 0, ['sync']);
  const st = parseState(gh.issues[0].body);
  delete st.dueBy;
  gh.issues[0].body = gh.issues[0].body.replace(/<!-- project-watch .* -->/s, `<!-- project-watch ${JSON.stringify(st)} -->`);
  const r = await run(gh, [f], 10, ['sync']);
  assert.deepEqual(types(r), []);
  assert.equal(parseState(gh.issues[0].body).dueBy, '2026-12-04T12:30:00.000Z');
  assert.match(gh.issues[0].body, /Resolve by:/);
  assert.equal(gh.comments[1], undefined);
});

test('an open alert whose check could not run stays on the dashboard', async () => {
  const gh = fakeGitHub();
  await run(gh, [finding()], 0);
  const r = await run(gh, [], 10, ['site']);
  assert.equal(r.snapshot.length, 1);
  assert.equal(r.snapshot[0].key, 'media-broken');
});

test('the digest lives on one issue that checks never close', async () => {
  const gh = fakeGitHub();
  const now = new Date(t0);
  const first = await run(gh, [], 0);
  await postDigest({ gh, cfg, text: 'day 1', digestThread: first.digestThread, ensureLabels: first.ensureLabels, now });
  const second = await run(gh, [], 24 * 60, ['media', 'site', 'ci', 'deploy', 'sync', 'deadlines']);
  assert.deepEqual(types(second), []);
  await postDigest({ gh, cfg, text: 'day 2', digestThread: second.digestThread, ensureLabels: second.ensureLabels, now });
  assert.equal(gh.issues.length, 1);
  assert.equal(gh.issues[0].state, 'open');
  assert.equal(gh.comments[1].length, 2);
});
