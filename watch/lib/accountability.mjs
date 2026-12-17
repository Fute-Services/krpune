/**
 * Who owns an alert, by when it must be fixed, and what it does to delivery.
 *
 * Every alert carries four things, so nobody has to ask:
 *   owner       a role, mapped to named people in watch.config.json
 *   action      what to do (the finding's `todo`)
 *   resolve by  a date and time, fixed when the alert opens
 *   impact      what happens to delivery if it is not done
 *
 * Pure functions, no network.
 */
import { prettyDate, ymdInZone } from './deadline.mjs';
import { drillTimings } from './drill.mjs';

const DAY_MS = 24 * 3600 * 1000;

/** Offset of `timeZone` from UTC at `ms`, in ms (IST = +19800000). */
function zoneOffset(ms, timeZone) {
  const p = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(ms));
  const get = (t) => Number(p.find((x) => x.type === t).value);
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - Math.floor(ms / 1000) * 1000;
}

/** The instant that is `hh:mm` on `ymd` in `timeZone`, as an ISO string. */
export function zonedIso(ymd, hh, mm, timeZone) {
  const guess = Date.parse(`${ymd}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00Z`);
  return new Date(guess - zoneOffset(guess, timeZone)).toISOString();
}

/** `n` working days after `ymd` (n = 0 is `ymd` itself, moved forward to a working day). */
export function addWorkingDays(ymd, n, workingDays = [1, 2, 3, 4, 5], holidays = []) {
  let ms = Date.parse(`${ymd}T00:00:00Z`);
  const ok = (t) => workingDays.includes(new Date(t).getUTCDay()) && !holidays.includes(new Date(t).toISOString().slice(0, 10));
  while (!ok(ms)) ms += DAY_MS;
  for (let left = n; left > 0;) {
    ms += DAY_MS;
    if (ok(ms)) left--;
  }
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * When an alert opened at `openedIso` must be fixed by.
 *   critical: a number of hours, round the clock
 *   action:   end of the working day, N working days later
 * A finding can set its own (`resolveBy`), as milestone alerts do.
 */
export function resolveByFor(finding, openedIso, cfg) {
  if (finding.resolveBy) return finding.resolveBy;
  const rule = finding.drill
    ? { minutes: drillTimings(cfg).resolveWithinMinutes }
    : cfg.resolveWithin?.[finding.level] ?? {};
  if (rule.minutes != null || rule.hours != null) {
    const ms = ((rule.hours ?? 0) * 60 + (rule.minutes ?? 0)) * 60000;
    return new Date(Date.parse(openedIso) + ms).toISOString();
  }
  const d = cfg.deadlines ?? {};
  const ymd = addWorkingDays(ymdInZone(new Date(openedIso), cfg.timezone), rule.workingDays ?? 2, d.workingDays, d.holidays);
  const [hh, mm] = (cfg.resolveWithin?.endOfDay ?? '18:00').split(':').map(Number);
  return zonedIso(ymd, hh, mm, cfg.timezone);
}

/** "16 Dec 2026, 18:00" in the project's time zone. */
export function prettyDateTime(iso, timeZone) {
  const ymd = ymdInZone(new Date(iso), timeZone);
  const hm = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
  return `${prettyDate(ymd)}, ${hm}`;
}

/** GitHub logins responsible for a finding. Milestone alerts name their own. */
export function ownersOf(finding, cfg) {
  if (finding.ownerLogins?.length) return finding.ownerLogins;
  const mapped = cfg.people?.owners?.[finding.owner];
  if (mapped?.length) return mapped;
  return cfg.people?.assignees ?? [];
}

/**
 * A person's name as people read it. GitHub logins never appear in any
 * message, email or comment: a login without a name in people.names is
 * simply left out, and the role is shown instead.
 */
export function personName(login, cfg) {
  return (login && cfg.people?.names?.[login]) || null;
}

export function ownerNames(finding, cfg) {
  return ownersOf(finding, cfg).map((l) => personName(l, cfg)).filter(Boolean);
}

/** "Web developer (Yogesh)": the role and the names, never a GitHub login. */
export function ownerLabel(finding, cfg) {
  const names = ownerNames(finding, cfg);
  if (finding.ownerLogins?.length) return names.length ? `${finding.owner} (${names.join(', ')})` : finding.owner;
  if (names.length) return `${finding.owner} (${names.join(', ')})`;
  return ownersOf(finding, cfg).length ? finding.owner : `${finding.owner} (nobody named yet)`;
}

/**
 * The delivery impact line. Every check says what the problem costs on its
 * own; when a milestone is set, the alert also names the date it threatens.
 * The text must not change from run to run while the facts stay the same.
 */
export function deliveryImpact(finding, next) {
  if (finding.check === 'deadlines' || finding.check === 'drill') return finding.impact ?? '';
  const base = finding.impact ?? '';
  if (!next) return `${base} No delivery milestone is set, so the effect on a committed date cannot be measured.`.trim();
  const due = prettyDate(next.dueYmd);
  if (finding.level === 'critical') return `${base} "${next.title}" (due ${due}) is at risk until this is fixed.`.trim();
  return `${base} Left past its resolve-by date, it eats into the time for "${next.title}" (due ${due}).`.trim();
}
