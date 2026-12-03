import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workingDaysLeft, estimateDays, workLeft, milestoneStatus, ymdInZone, hourInZone } from '../lib/deadline.mjs';
import { classifyMedia, parseGitLog, findBehind } from '../lib/checks.mjs';
import { sameFacts, parseWording, render } from '../lib/message.mjs';
import { inQuietHours, shouldPush } from '../lib/notify.mjs';
import { parseState, withState, decide, hashOf, prettyDuration } from '../lib/threads.mjs';

const dcfg = { workingDays: [1, 2, 3, 4, 5], holidays: [], defaultEstimateDays: 1, atRiskSlack: 1 };
const issue = (login, est) => ({
  assignees: login ? [{ login }] : [],
  labels: est ? [{ name: `est:${est}d` }] : [],
});

test('working days: counts today and the due date, skips the weekend', () => {
  // 2 Dec 2026 is a Wednesday.
  assert.equal(workingDaysLeft('2026-12-02', '2026-12-02'), 1);
  assert.equal(workingDaysLeft('2026-12-02', '2026-12-04'), 3);
  assert.equal(workingDaysLeft('2026-12-02', '2026-12-07'), 4); // Wed Thu Fri Mon
  assert.equal(workingDaysLeft('2026-12-05', '2026-12-06'), 0); // Sat to Sun
});

test('working days: negative when overdue, and holidays are skipped', () => {
  assert.equal(workingDaysLeft('2026-12-04', '2026-12-02'), -2);
  assert.equal(workingDaysLeft('2026-12-07', '2026-12-04'), -1); // only Monday counts
  assert.equal(workingDaysLeft('2026-12-02', '2026-12-04', [1, 2, 3, 4, 5], ['2026-12-03']), 2);
});

test('estimates come from est: labels, with a default', () => {
  assert.equal(estimateDays(issue('a', 3)), 3);
  assert.equal(estimateDays(issue('a', 0.5)), 0.5);
  assert.equal(estimateDays(issue('a'), 2), 2);
});

test('work left is the busiest owner, not the total', () => {
  const w = workLeft([issue('a', 2), issue('a', 1), issue('b', 2), issue(null, 1)]);
  assert.equal(w.days, 3);
  assert.deepEqual(w.byOwner, { a: 3, b: 2, unassigned: 1 });
});

test('milestone status: ok, risk, slip, done', () => {
  const at = (dueYmd, issues) => milestoneStatus({ todayYmd: '2026-12-02', dueYmd, issues, cfg: dcfg });
  assert.equal(at('2026-12-11', [issue('a', 2)]).status, 'ok'); // 8 days, 2 work
  assert.equal(at('2026-12-04', [issue('a', 2)]).status, 'risk'); // 3 days, 2 work, slack 1
  const slip = at('2026-12-04', [issue('a', 5)]);
  assert.equal(slip.status, 'slip');
  assert.equal(slip.slack, -2);
  assert.equal(at('2026-12-04', []).status, 'done');
});

test('time zone helpers use the project zone, not UTC', () => {
  const d = new Date('2026-12-01T20:00:00Z'); // 01:30 on 2 Dec in India
  assert.equal(ymdInZone(d, 'Asia/Kolkata'), '2026-12-02');
  assert.equal(hourInZone(d, 'Asia/Kolkata'), 1);
});

const mcfg = { exactTypes: ['mp4', 'png'], pointerMaxBytes: 1024 };

test('media: a Git LFS pointer served as 200 is caught even mid-deploy', () => {
  const r = classifyMedia({ expected: 104892919, status: 200, size: 134, ext: 'mp4', exact: false, cfg: mcfg });
  assert.equal(r, 'pointer');
});

test('media: exact size is only enforced when the live commit matches', () => {
  const base = { expected: 5000000, status: 200, size: 4999999, ext: 'png', cfg: mcfg };
  assert.equal(classifyMedia({ ...base, exact: true }), 'mismatch');
  assert.equal(classifyMedia({ ...base, exact: false }), null);
  assert.equal(classifyMedia({ ...base, exact: true, size: 5000000 }), null);
});

test('media: missing file, unknown size, and compressible types', () => {
  assert.equal(classifyMedia({ expected: 10, status: 404, size: null, ext: 'png', exact: true, cfg: mcfg }), 'missing');
  assert.equal(classifyMedia({ expected: 5000000, status: 200, size: null, ext: 'png', exact: true, cfg: mcfg }), null);
  assert.equal(classifyMedia({ expected: 9000, status: 200, size: 3000, ext: 'json', exact: true, cfg: mcfg }), null);
});

test('sync: a file changed on one side only is reported, in both directions', () => {
  const log = [
    '@@ccc|300', '', 'desktop/src/pages/Home.tsx',
    '@@bbb|200', '', 'web/src/pages/Home.tsx', 'web/src/components/Sidebar.tsx', 'web/src/chatbot/tour.ts',
    '@@aaa|100', '', 'desktop/src/pages/Login.tsx', 'web/src/only-web.ts',
  ].join('\n');
  const commits = parseGitLog(log);
  assert.equal(commits.length, 3);
  const present = new Set([
    'web/src/pages/Home.tsx', 'desktop/src/pages/Home.tsx',
    'web/src/components/Sidebar.tsx', 'desktop/src/components/Sidebar.tsx',
    'web/src/chatbot/tour.ts', 'desktop/src/chatbot/tour.ts',
    'web/src/pages/Login.tsx', 'desktop/src/pages/Login.tsx',
    'web/src/only-web.ts',
  ]);
  const behind = findBehind({ commits, a: 'web/src', b: 'desktop/src', ignore: ['chatbot/'], exists: (p) => present.has(p) });
  assert.deepEqual(behind, [
    { file: 'components/Sidebar.tsx', changedIn: 'web/src', behind: 'desktop/src' },
    { file: 'pages/Login.tsx', changedIn: 'desktop/src', behind: 'web/src' },
  ]);
});

test('sync: a later change on the waiting side is the catch-up; a third change reopens it', () => {
  const run = (log) => findBehind({ commits: parseGitLog(log), a: 'web/src', b: 'desktop/src', exists: () => true });
  assert.deepEqual(run('@@b|200\n\ndesktop/src/a.ts\n@@a|100\n\nweb/src/a.ts'), []);
  assert.deepEqual(
    run('@@c|300\n\nweb/src/a.ts\n@@b|200\n\ndesktop/src/a.ts\n@@a|100\n\nweb/src/a.ts'),
    [{ file: 'a.ts', changedIn: 'web/src', behind: 'desktop/src' }],
  );
});

test('sync: one commit touching both copies is in sync', () => {
  const commits = parseGitLog('@@aaa|100\n\nweb/src/a.ts\ndesktop/src/a.ts');
  assert.deepEqual(findBehind({ commits, a: 'web/src', b: 'desktop/src', exists: () => true }), []);
});

test('AI wording is rejected when a number changes, appears or disappears', () => {
  const original = 'walkthrough.mp4 is 134 bytes, it should be 104.9 MB. Commit 52608fd.';
  assert.ok(sameFacts(original, 'The file walkthrough.mp4 is only 134 bytes but should be 104.9 MB (commit 52608fd).'));
  assert.ok(!sameFacts(original, 'walkthrough.mp4 is 134 bytes, it should be 105 MB. Commit 52608fd.'));
  assert.ok(!sameFacts(original, 'walkthrough.mp4 is tiny, it should be 104.9 MB. Commit 52608fd.'));
  assert.ok(!sameFacts(original, original + ' Fix it within 2 hours.'));
});

test('AI reply is parsed only in the expected two-line shape', () => {
  assert.deepEqual(parseWording('WHAT: The site is down.\nDO: Roll back.'), { what: 'The site is down.', todo: 'Roll back.' });
  assert.equal(parseWording('Sure! The site is down.'), null);
});

test('message carries what, do, owner and deadline impact', () => {
  const text = render(
    { level: 'critical', title: 'T', what: 'W', todo: 'D', owner: 'O', impact: 'I' },
    { project: 'KRC Pune' },
  );
  assert.equal(text, 'KRC Pune - URGENT\nT\n\nW\nDo this: D\nOwner: O\nDeadline impact: I');
});

test('quiet hours wrap past midnight and never hold back a critical alert', () => {
  const q = { from: 22, to: 8 };
  assert.ok(inQuietHours(23, q));
  assert.ok(inQuietHours(3, q));
  assert.ok(!inQuietHours(8, q));
  assert.ok(!inQuietHours(21, q));
  assert.ok(shouldPush('critical', 3, q));
  assert.ok(!shouldPush('action', 3, q));
  assert.ok(shouldPush('action', 10, q));
});

test('thread state survives a round trip through the issue body', () => {
  const state = { key: 'media-broken', check: 'media', opened: '2026-12-02T08:00:00.000Z' };
  assert.deepEqual(parseState(withState('Some **markdown** text', state)), state);
  assert.equal(parseState('an ordinary issue'), null);
});

test('reminders: every 30 minutes, escalate once after an hour, stop when acknowledged', () => {
  const notify = { criticalRepeatMinutes: 30, escalateAfterMinutes: 60 };
  const t0 = Date.parse('2026-12-02T08:00:00Z');
  const state = { opened: new Date(t0).toISOString(), last: new Date(t0).toISOString(), escalated: false };
  const at = (min, extra = {}) =>
    decide({ state: { ...state, ...extra.state }, level: extra.level ?? 'critical', acked: extra.acked ?? false, nowMs: t0 + min * 60000, notify });

  assert.deepEqual(at(10), { remind: false, escalate: false });
  assert.deepEqual(at(30), { remind: true, escalate: false });
  assert.deepEqual(at(65), { remind: true, escalate: true });
  assert.deepEqual(at(65, { state: { escalated: true } }), { remind: true, escalate: false });
  assert.deepEqual(at(65, { acked: true }), { remind: false, escalate: false });
  assert.deepEqual(at(65, { level: 'action' }), { remind: false, escalate: false });
});

test('the same problem hashes the same; a changed fact does not', () => {
  const f = { level: 'action', title: 'T', what: 'W', todo: 'D', check: 'deadlines', impact: 'late by 2 days' };
  assert.equal(hashOf(f), hashOf({ ...f, owner: 'someone else' }));
  assert.notEqual(hashOf(f), hashOf({ ...f, impact: 'late by 3 days' }));
  assert.equal(prettyDuration(45 * 60000), '45 min');
  assert.equal(prettyDuration(130 * 60000), '2 h 10 min');
});
