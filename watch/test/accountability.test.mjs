// Owner, resolve-by, delivery impact, committed milestones and the drill.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveByFor, addWorkingDays, zonedIso, ownerLabel, deliveryImpact, prettyDateTime } from '../lib/accountability.mjs';
import { planMilestoneSync } from '../lib/milestones.mjs';
import { drillCheck } from '../lib/drill.mjs';

const cfg = {
  timezone: 'Asia/Kolkata', siteUrl: 'https://example.test',
  resolveWithin: { critical: { hours: 4 }, action: { workingDays: 2 }, endOfDay: '18:00' },
  deadlines: { workingDays: [1, 2, 3, 4, 5], holidays: ['2026-12-25'] },
  people: { assignees: ['dev'], lead: 'boss', owners: { 'Web developer': ['webdev'] }, names: { webdev: 'Ravi', a: 'Asha' } },
};

test('zonedIso turns a local time in the project zone into UTC', () => {
  assert.equal(zonedIso('2026-12-04', 18, 0, 'Asia/Kolkata'), '2026-12-04T12:30:00.000Z');
  assert.equal(zonedIso('2026-07-01', 9, 0, 'Europe/London'), '2026-07-01T08:00:00.000Z'); // summer time
});

test('working days skip weekends and holidays', () => {
  assert.equal(addWorkingDays('2026-12-04', 1, [1, 2, 3, 4, 5]), '2026-12-07'); // Fri -> Mon
  assert.equal(addWorkingDays('2026-12-24', 1, [1, 2, 3, 4, 5], ['2026-12-25']), '2026-12-28');
  assert.equal(addWorkingDays('2026-12-05', 0, [1, 2, 3, 4, 5]), '2026-12-07'); // Sat -> Mon
});

test('resolve-by: hours for critical, working days for action, the milestone date for deadlines', () => {
  assert.equal(resolveByFor({ level: 'critical' }, '2026-12-02T08:00:00.000Z', cfg), '2026-12-02T12:00:00.000Z');
  // Thu 24 Dec + 2 working days, Christmas and the weekend off -> Tue 29 Dec 18:00 IST.
  assert.equal(resolveByFor({ level: 'action' }, '2026-12-24T05:00:00.000Z', cfg), '2026-12-29T12:30:00.000Z');
  assert.equal(resolveByFor({ level: 'critical', drill: true }, '2026-12-02T08:00:00.000Z', cfg), '2026-12-02T08:20:00.000Z');
  assert.equal(resolveByFor({ level: 'action', resolveBy: 'X' }, '2026-12-24T05:00:00.000Z', cfg), 'X');
  assert.equal(prettyDateTime('2026-12-28T12:30:00.000Z', 'Asia/Kolkata'), '28 Dec 2026, 18:00');
});

test('owner: a role maps to named people, and a GitHub login is never shown', () => {
  assert.equal(ownerLabel({ owner: 'Web developer' }, cfg), 'Web developer (Ravi)');
  assert.equal(ownerLabel({ owner: 'Designer' }, cfg), 'Designer'); // 'dev' has no name: the role alone
  assert.equal(ownerLabel({ owner: 'Milestone task owners', ownerLogins: ['a', 'b'] }, cfg), 'Milestone task owners (Asha)');
  assert.equal(ownerLabel({ owner: 'X' }, { people: {} }), 'X (nobody named yet)');
});

test('delivery impact names the milestone when one is set, and says so when none is', () => {
  const next = { title: 'Client demo', dueYmd: '2027-01-08' };
  assert.equal(deliveryImpact({ level: 'critical', impact: 'Site down.' }, next), 'Site down. "Client demo" (due 8 Jan 2027) is at risk until this is fixed.');
  assert.match(deliveryImpact({ level: 'action', impact: 'A.' }, next), /eats into the time for "Client demo"/);
  assert.match(deliveryImpact({ level: 'action', impact: 'A.' }, null), /No delivery milestone is set/);
  assert.equal(deliveryImpact({ check: 'deadlines', impact: 'late by 2' }, next), 'late by 2');
});

test('milestones: create the missing, correct a changed date, leave the rest', () => {
  const ops = planMilestoneSync(
    [
      { title: 'Client demo', due: '2027-01-08' },
      { title: 'Handover', due: '2027-02-01' },
      { title: 'Same', due: '2027-03-01' },
      { title: 'Bad date', due: 'soon' },
    ],
    [
      { number: 3, title: 'handover', due_on: '2027-01-25T08:00:00Z', state: 'open' },
      { number: 4, title: 'Same', due_on: '2027-03-01T08:00:00Z', state: 'open' },
      { number: 5, title: 'Only on GitHub', due_on: null, state: 'open' },
    ],
  );
  assert.deepEqual(ops.map((o) => `${o.method} ${o.path} ${o.body.due_on}`), [
    'POST /milestones 2027-01-08T12:00:00Z',
    'PATCH /milestones/3 2027-02-01T12:00:00Z',
  ]);
});

test('drill: starts on request, runs its course, then resolves', () => {
  const now = new Date('2026-12-16T10:00:00Z');
  assert.equal(drillCheck(cfg, { start: false, openIssue: null, now }).ran, false);
  assert.equal(drillCheck(cfg, { start: true, openIssue: null, now }).findings[0].key, 'drill');
  const issue = { created_at: '2026-12-16T09:45:00Z' };
  assert.equal(drillCheck(cfg, { openIssue: issue, openedIso: issue.created_at, now }).findings.length, 1);
  const later = new Date('2026-12-16T10:20:00Z');
  const done = drillCheck(cfg, { openIssue: issue, openedIso: issue.created_at, now: later });
  assert.equal(done.ran, true);
  assert.equal(done.findings.length, 0);
});

import { plainNudge, nudge } from '../lib/message.mjs';

test('follow-up notes talk to the owner by name, and the AI may not change a fact', async () => {
  const c = { project: 'KRC', people: { lead: 'boss', names: { dev1: 'Yogesh', boss: 'Anil' } }, ai: { endpoint: 'https://ai.test', model: 'm', timeoutMs: 1000 } };
  const f = { title: 'Site is down', owner: 'Web developer', ownerLogins: ['dev1'], ownerText: 'Web developer (@dev1)', resolveByText: '16 Dec 2026, 18:00' };
  const overdue = plainNudge({ type: 'overdue', finding: f, openFor: '2 days' }, c);
  assert.match(overdue, /^Yogesh, the deadline for "Site is down" has passed\. It had to be fixed by 16 Dec 2026, 18:00/);
  assert.match(plainNudge({ type: 'escalated', finding: f, openFor: '1 hour' }, c), /^Anil, nobody has picked up "Site is down" in 1 hour/);

  const realFetch = globalThis.fetch;
  try {
    const reply = (content) => { globalThis.fetch = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content } }] }) }); };
    const e = { type: 'overdue', finding: f, openFor: '2 days' };
    reply('Yogesh, "Site is down" missed its deadline of 16 Dec 2026, 18:00 and has been open 2 days. Please fix it today or tell the lead what is in the way.');
    assert.match(await nudge(e, c, { apiKey: 'k' }), /missed its deadline/);
    reply('Yogesh, "Site is down" was due 17 Dec 2026, 18:00. Fix it.'); // moved the date
    assert.equal(await nudge(e, c, { apiKey: 'k' }), overdue);
    reply('Yogesh, the site missed 16 Dec 2026, 18:00 after 2 days.'); // dropped the title
    assert.equal(await nudge(e, c, { apiKey: 'k' }), overdue);
    assert.equal(await nudge(e, c, { apiKey: '' }), overdue);
  } finally {
    globalThis.fetch = realFetch;
  }
});
