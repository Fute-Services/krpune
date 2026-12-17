// Tests for the team notifications server (api/). No network, no database.
//   node --test test/api.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, createDecipheriv, createPublicKey, hkdfSync, randomBytes, verify } from 'node:crypto';
import { encrypt, generateVapidKeys, sendPush, validSubscriptionKeys } from '../api/_lib/webpush.js';
import { issueToken, verifyToken, sameSecret } from '../api/_lib/auth.js';
import { parseRecipients, recipientsFor, templateParams, cleanParam } from '../api/_lib/whatsapp.js';
import { normalizeEvent } from '../api/_lib/deliver.js';
import { toServerEvent } from '../watch/lib/notify.mjs';
import { normalizeState, issueStatus } from '../api/_lib/dashboard.js';
import { watchedRepos } from '../api/watch/tick.js';

process.env.TEAM_SESSION_SECRET = 'x'.repeat(40);

/** The browser's side of RFC 8291, to check what encrypt() produces. */
function decrypt(body, ua, authSecret) {
  const salt = body.subarray(0, 16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const sealed = body.subarray(21 + idlen);
  const shared = ua.computeSecret(asPublic);
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', shared, authSecret, info, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(sealed.subarray(-16));
  const plain = Buffer.concat([d.update(sealed.subarray(0, -16)), d.final()]);
  assert.equal(plain.at(-1), 2, 'last-record delimiter');
  return plain.subarray(0, -1).toString();
}

test('web push: the payload decrypts on the browser side', () => {
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  const auth = randomBytes(16);
  const msg = JSON.stringify({ title: 'Site down', body: 'हिंदी ✓' });
  const body = encrypt(msg, { p256dh: ua.getPublicKey().toString('base64url'), auth: auth.toString('base64url') });
  assert.equal(body.readUInt32BE(16), 4096);
  assert.equal(decrypt(body, ua, auth), msg);
});

test('web push: the VAPID header is a valid ES256 JWT for the push service', async () => {
  const keys = generateVapidKeys();
  Object.assign(process.env, { VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey, VAPID_SUBJECT: 'mailto:t@example.com' });
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  let seen;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { seen = { url, init }; return new Response(null, { status: 201 }); };
  try {
    const r = await sendPush(
      { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', p256dh: ua.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') },
      { title: 't' },
      { urgency: 'high' },
    );
    assert.equal(r.ok, true);
  } finally {
    globalThis.fetch = realFetch;
  }
  const h = seen.init.headers;
  assert.equal(h.Urgency, 'high');
  assert.equal(h['Content-Encoding'], 'aes128gcm');
  const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(h.Authorization);
  assert.equal(k, keys.publicKey);
  const [hdr, claims, sig] = jwt.split('.');
  const c = JSON.parse(Buffer.from(claims, 'base64url'));
  assert.equal(c.aud, 'https://fcm.googleapis.com');
  assert.equal(c.sub, 'mailto:t@example.com');
  const pub = Buffer.from(keys.publicKey, 'base64url');
  const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') }, format: 'jwk' });
  assert.ok(verify('sha256', Buffer.from(`${hdr}.${claims}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));
});

test('web push: a dropped subscription is reported as gone', async () => {
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('gone', { status: 410 });
  try {
    const r = await sendPush({ endpoint: 'https://push.example/x', p256dh: ua.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') }, {});
    assert.deepEqual([r.ok, r.gone], [false, true]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('team token: valid until it expires, and cannot be forged', () => {
  const now = Date.parse('2026-12-04T10:00:00Z');
  const { token } = issueToken(now);
  assert.equal(verifyToken(token, now + 1000), true);
  assert.equal(verifyToken(token, now + 31 * 24 * 3600 * 1000), false);
  const [payload, sig] = token.split('.');
  const later = Buffer.from(JSON.stringify({ exp: now + 999 * 24 * 3600 * 1000 })).toString('base64url');
  assert.equal(verifyToken(`${later}.${sig}`, now), false);
  assert.equal(verifyToken(`${payload}.`, now), false);
  assert.equal(verifyToken('', now), false);
});

test('web push: keys that are not a P-256 point are dropped, not thrown', async () => {
  const realFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => { called = true; return new Response(null, { status: 201 }); };
  try {
    const r = await sendPush({ endpoint: 'https://push.example/x', p256dh: 'not-a-key', auth: 'nope' }, {});
    assert.deepEqual([r.ok, r.gone, called], [false, true, false]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('web push: subscription keys are checked before they are stored', () => {
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  const p256dh = ua.getPublicKey().toString('base64url');
  const auth = randomBytes(16).toString('base64url');
  assert.equal(validSubscriptionKeys({ p256dh, auth }), true);
  assert.equal(validSubscriptionKeys({ p256dh, auth: randomBytes(8).toString('base64url') }), false);
  assert.equal(validSubscriptionKeys({ p256dh: 'abc', auth }), false);
  const offCurve = Buffer.alloc(65, 1); offCurve[0] = 4;
  assert.equal(validSubscriptionKeys({ p256dh: offCurve.toString('base64url'), auth }), false);
  assert.equal(validSubscriptionKeys(undefined), false);
});

test('team token: changing the PIN signs every device out', () => {
  const now = Date.parse('2026-12-04T10:00:00Z');
  const before = process.env.TEAM_PIN;
  try {
    process.env.TEAM_PIN = '111111';
    const { token } = issueToken(now);
    assert.equal(verifyToken(token, now), true);
    process.env.TEAM_PIN = '222222';
    assert.equal(verifyToken(token, now), false);
  } finally {
    if (before === undefined) delete process.env.TEAM_PIN; else process.env.TEAM_PIN = before;
  }
});

test('secrets compare equal only when equal', () => {
  assert.equal(sameSecret('123456', '123456'), true);
  assert.equal(sameSecret('123456', '123457'), false);
  assert.equal(sameSecret('1234', '123456'), false);
});

test('whatsapp: recipients and who gets what', () => {
  const r = parseRecipients('+91 98123 45678:all, +919800000000:critical,+919811111111:lead, 123:all, +919822222222:bogus');
  assert.deepEqual(r.map((x) => x.to), ['919812345678', '919800000000', '919811111111', '919822222222']);
  assert.equal(r[3].mode, 'all');
  const to = (e) => recipientsFor(e, r).map((x) => x.to.slice(-1));
  assert.deepEqual(to({ kind: 'opened', level: 'critical' }), ['8', '0', '1', '2']);
  assert.deepEqual(to({ kind: 'opened', level: 'action' }), ['8', '2']);
  assert.deepEqual(to({ kind: 'escalated', level: 'critical' }), ['1']);
  assert.deepEqual(to({ kind: 'digest', level: 'info' }), []);
});

test('whatsapp: template values have no newlines and stay short', () => {
  assert.equal(cleanParam('a\nb\t\tc     d'), 'a b c d');
  assert.equal(cleanParam(''), '-');
  assert.equal(cleanParam('x'.repeat(400), 300).length, 300);
  const p = templateParams({ project: 'KRC Pune', kind: 'reminder', level: 'critical', title: 'Site down', action: 'Redeploy\nnow', url: 'https://github.com/x/1' });
  assert.deepEqual(p, ['KRC Pune - Critical (Still not fixed)', 'Site down', 'Redeploy now', 'https://github.com/x/1']);
});

test('events from the watcher are checked', () => {
  assert.match(normalizeEvent({ kind: 'nope', title: 'x' }).error, /kind/);
  assert.match(normalizeEvent({ kind: 'opened' }).error, /title/);
  const { event } = normalizeEvent({ kind: 'opened', title: 'T', level: 'weird', url: 'javascript:alert(1)', push: false });
  assert.deepEqual([event.level, event.url, event.push], ['action', null, false]);
});

test('watcher events map onto server events', () => {
  const cfg = { project: 'KRC Pune' };
  const finding = { key: 'site:/', level: 'critical', title: 'Site is down', todo: 'Check Vercel' };
  const opened = toServerEvent({ type: 'opened', finding, url: 'https://github.com/i/1', text: 'KRC Pune - URGENT\nSite is down\n\nIt failed.\nDo this: Check Vercel\nOwner: web' }, cfg, true);
  assert.deepEqual(
    [opened.kind, opened.key, opened.level, opened.body, opened.action, opened.push],
    ['opened', 'site:/', 'critical', 'It failed.\nDo this: Check Vercel\nOwner: web', 'Check Vercel', true],
  );
  const resolved = toServerEvent({ type: 'resolved', key: 'site:/', title: 'Site is down', level: 'critical', url: 'u', openFor: '20 min' }, cfg, false);
  assert.deepEqual([resolved.kind, resolved.key, resolved.push], ['resolved', 'site:/', false]);
  assert.equal(normalizeEvent(opened).error, undefined);
  assert.equal(normalizeEvent(resolved).error, undefined);
});

test('dashboard: the watcher state is checked and trimmed', () => {
  assert.match(normalizeState({}).error, /project/);
  assert.match(normalizeState({ project: 'KRC Pune' }).error, /ranAt/);
  const { state } = normalizeState({
    project: 'KRC Pune', ranAt: '2026-12-16T05:00:00Z',
    issues: [
      { number: 5, key: 'sync-behind', title: 'T', level: 'weird', openedAt: '2026-12-03T12:10:37Z', resolveBy: '2026-12-07T12:30:00Z', url: 'javascript:x', assignees: ['a', 'b'] },
      { number: 'x', key: 'bad', openedAt: '2026-12-03T12:10:37Z' },
      { number: 6, key: 'no-date' },
    ],
    milestones: [{ number: 1, title: 'Demo', due: '2027-01-08', status: 'risk' }, { number: 2, due: 'soon' }],
  });
  assert.equal(state.issues.length, 1);
  assert.deepEqual([state.issues[0].level, state.issues[0].url, state.issues[0].assignees], ['action', null, 'a,b']);
  assert.equal(state.issues[0].resolveBy, '2026-12-07T12:30:00.000Z');
  assert.deepEqual(state.milestones.map((m) => m.status), ['risk']);
});

test('dashboard: pending, overdue and resolved', () => {
  const now = Date.parse('2026-12-16T05:00:00Z');
  const row = { resolve_by: '2026-12-15T12:30:00Z', resolved_at: null, acked_at: null };
  assert.deepEqual(issueStatus(row, now), { status: 'overdue', acknowledged: false, late: true });
  assert.deepEqual(issueStatus({ ...row, resolve_by: '2026-12-17T12:30:00Z', acked_at: 'x' }, now), { status: 'pending', acknowledged: true, late: false });
  assert.deepEqual(issueStatus({ ...row, resolved_at: '2026-12-15T10:00:00Z' }, now), { status: 'resolved', late: false });
  assert.deepEqual(issueStatus({ ...row, resolved_at: '2026-12-16T01:00:00Z' }, now), { status: 'resolved', late: true });
  assert.deepEqual(issueStatus({ resolve_by: null, resolved_at: null }, now).status, 'pending');
});

test('overdue goes to the lead and the owners; acknowledgements go nowhere on WhatsApp', () => {
  const r = parseRecipients('+919812345678:all,+919800000000:critical,+919811111111:lead');
  const to = (e) => recipientsFor(e, r).map((x) => x.to.slice(-1));
  assert.deepEqual(to({ kind: 'overdue', level: 'action' }), ['8', '1']);
  assert.deepEqual(to({ kind: 'acknowledged', level: 'info' }), []);
  const ev = toServerEvent({
    type: 'overdue', url: 'https://github.com/i/5', openFor: '12 days',
    finding: { key: 'sync-behind', level: 'action', title: 'Out of sync', todo: 'Copy it', ownerText: 'Web developer (@dev)', resolveByText: '7 Dec 2026, 18:00', impact: 'Desktop differs.' },
  }, { project: 'KRC Pune' }, true);
  assert.equal(ev.kind, 'overdue');
  assert.match(ev.body, /Owner: Web developer \(@dev\)\nResolve by: 7 Dec 2026, 18:00\nDeadline impact: Desktop differs\./);
  assert.equal(normalizeEvent(ev).error, undefined);
});

test('tick: only well-formed repository names are dispatched', () => {
  assert.deepEqual(watchedRepos({ WATCH_REPOS: 'Fute-Services/krpune, Fute-Services/next.site , bad repo, ../x' }), ['Fute-Services/krpune', 'Fute-Services/next.site']);
  assert.deepEqual(watchedRepos({}), ['Fute-Services/krpune']);
});

import { parseEmailRecipients, emailRecipientsFor, emailSubject, emailHtml } from '../api/_lib/email.js';

test('email: recipients parse, and only desk-worthy events are emailed', () => {
  const list = parseEmailRecipients('A@x.com:all, lead@x.com:lead, bad-address, c@y.in');
  assert.deepEqual(list, [{ to: 'a@x.com', mode: 'all' }, { to: 'lead@x.com', mode: 'lead' }, { to: 'c@y.in', mode: 'all' }]);
  const to = (ev) => emailRecipientsFor(ev, list).map((r) => r.to);
  assert.deepEqual(to({ kind: 'digest' }), ['a@x.com', 'lead@x.com', 'c@y.in']);
  assert.deepEqual(to({ kind: 'escalated', level: 'critical' }), ['lead@x.com']);
  assert.deepEqual(to({ kind: 'overdue', level: 'action' }).length, 3);
  assert.deepEqual(to({ kind: 'opened', level: 'critical' }).length, 3);
  assert.deepEqual(to({ kind: 'opened', level: 'action' }), []);
  assert.deepEqual(to({ kind: 'reminder', level: 'critical' }), []);
  assert.deepEqual(to({ kind: 'acknowledged', level: 'info' }), []);
});

test('email: subject is one line and HTML is escaped', () => {
  assert.equal(emailSubject({ kind: 'overdue', project: 'KRC', title: 'Site\ndown' }), 'KRC · Overdue: Site down');
  const html = emailHtml({ kind: 'opened', level: 'critical', title: '<script>x</script>', body: 'a & b', url: 'https://x.test/"q' }, 'https://s.test');
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;') && html.includes('a &amp; b') && html.includes('&quot;q'));
});

import { digestSections, digestItem } from '../api/_lib/email.js';

test('email: the daily summary is laid out as sections and cards', () => {
  const body = 'Needs attention:\n- OVERDUE: Site sync. Owner: Web developer (Yogesh). Was due 7 Dec 2026, 18:00. Not acknowledged yet.\n\nLast 24 hours:\n- 3 commits on main';
  const s = digestSections(body);
  assert.deepEqual(s.map((x) => x.heading), ['Needs attention', 'Last 24 hours']);
  const card = digestItem(s[0].items[0]);
  assert.equal(card.status.label, 'Overdue');
  assert.equal(card.title, 'Site sync');
  assert.equal(card.owner, 'Web developer (Yogesh)');
  assert.equal(card.rest, 'Was due 7 Dec 2026, 18:00. Not acknowledged yet.');
  assert.equal(digestItem('3 commits on main'), null);
});
