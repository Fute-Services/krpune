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
  people: { assignees: ['dev'], lead: 'lead' },
  notify: { criticalRepeatMinutes: 30, escalateAfterMinutes: 60 },
};
const finding = (over = {}) => ({
  check: 'media', key: 'media-broken', level: 'critical',
  title: '1 media file on the live site is broken',
  what: 'walkthrough.mp4 is 134 bytes, it should be 100.0 MB.',
  todo: 'Redeploy.', owner: 'Web developer', ...over,
});
const t0 = Date.parse('2026-12-02T08:00:00Z');
const run = (gh, findings, minutes, ranChecks = ['media']) =>
  reconcile({
    gh, cfg, findings, now: new Date(t0 + minutes * 60000), log: () => {},
    results: ranChecks.map((name) => ({ name, ran: true })),
    compose: async () => ({}),
  });
const types = (r) => r.events.map((e) => e.type);

test('an alert is opened once, reminded, escalated, silenced by a reply, and closed when fixed', async () => {
  const gh = fakeGitHub();

  assert.deepEqual(types(await run(gh, [finding()], 0)), ['opened']);
  assert.equal(gh.issues.length, 1);
  assert.deepEqual(gh.issues[0].labels.map((l) => l.name), ['project-watch', 'watch:critical']);
  assert.deepEqual(gh.issues[0].assignees, ['dev']);
  assert.equal(parseState(gh.issues[0].body).key, 'media-broken');

  // Five minutes later the same problem is still there: say nothing.
  assert.deepEqual(types(await run(gh, [finding()], 5)), []);
  assert.equal(gh.issues.length, 1);

  assert.deepEqual(types(await run(gh, [finding()], 30)), ['reminder']);
  assert.deepEqual(types(await run(gh, [finding()], 35)), []); // not again 5 minutes later

  const escalated = await run(gh, [finding()], 65);
  assert.deepEqual(types(escalated), ['escalated']);
  assert.match(gh.comments[1].at(-1).body, /@lead please take a look/);
  assert.deepEqual(types(await run(gh, [finding()], 100)), ['reminder']); // escalates only once

  // Someone replies on the issue: reminders stop.
  gh.comments[1].push({ body: 'on it' });
  gh.issues[0].comments++;
  assert.deepEqual(types(await run(gh, [finding()], 200)), []);

  // The facts change: one update, on the same thread.
  const worse = finding({ title: '2 media files on the live site are broken', what: 'Two files are broken: 134 bytes and 120 bytes.' });
  assert.deepEqual(types(await run(gh, [worse], 210)), ['updated']);
  assert.equal(gh.issues.length, 1);
  assert.equal(gh.issues[0].title, '[Watch] 2 media files on the live site are broken');

  // Fixed.
  const fixed = await run(gh, [], 240);
  assert.deepEqual(types(fixed), ['resolved']);
  assert.equal(gh.issues[0].state, 'closed');
  assert.equal(fixed.events[0].openFor, '4 h');
});

test('an alert is not closed when its check could not run', async () => {
  const gh = fakeGitHub();
  await run(gh, [finding()], 0);
  assert.deepEqual(types(await run(gh, [], 10, ['site', 'ci'])), []);
  assert.equal(gh.issues[0].state, 'open');
});

test('an action item is opened once and never nags', async () => {
  const gh = fakeGitHub();
  const f = finding({ check: 'ci', key: 'ci-failed', level: 'action' });
  assert.deepEqual(types(await run(gh, [f], 0, ['ci'])), ['opened']);
  assert.deepEqual(types(await run(gh, [f], 600, ['ci'])), []);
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
