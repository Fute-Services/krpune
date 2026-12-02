/**
 * Deadline maths. Pure functions, no network, so the numbers in a notification
 * can always be reproduced by hand.
 *
 *   slack = working days left to the milestone - days of work still open
 *
 * "Days of work still open" is taken per owner and the largest is used, because
 * two people can work at the same time. With one developer this is the same as
 * a plain sum.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** 'YYYY-MM-DD' for `date` as seen in `timeZone`. */
export function ymdInZone(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  const get = (t) => parts.find((p) => p.type === t).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Hour of the day (0-23) for `date` as seen in `timeZone`. */
export function hourInZone(date, timeZone) {
  const h = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hour12: false }).format(date);
  return Number(h) % 24;
}

const toUtc = (ymd) => Date.parse(`${ymd}T00:00:00Z`);
const toYmd = (ms) => new Date(ms).toISOString().slice(0, 10);

function isWorkingDay(ms, workingDays, holidays) {
  return workingDays.includes(new Date(ms).getUTCDay()) && !holidays.includes(toYmd(ms));
}

/**
 * Working days from today to the due date, both included.
 * Negative when the due date has passed: -N means N working days overdue.
 */
export function workingDaysLeft(todayYmd, dueYmd, workingDays = [1, 2, 3, 4, 5], holidays = []) {
  const today = toUtc(todayYmd);
  const due = toUtc(dueYmd);
  let n = 0;
  if (due >= today) {
    for (let d = today; d <= due; d += DAY_MS) if (isWorkingDay(d, workingDays, holidays)) n++;
    return n;
  }
  for (let d = due + DAY_MS; d <= today; d += DAY_MS) if (isWorkingDay(d, workingDays, holidays)) n++;
  return -n;
}

/** Estimate in days from a label like `est:2d` or `est:0.5d`. */
export function estimateDays(issue, defaultDays = 1) {
  for (const l of issue.labels ?? []) {
    const name = typeof l === 'string' ? l : l.name;
    const m = /^est:\s*(\d+(?:\.\d+)?)\s*d$/i.exec(name ?? '');
    if (m) return Number(m[1]);
  }
  return defaultDays;
}

/** Open work per owner, and the largest of them. */
export function workLeft(issues, defaultDays = 1) {
  const byOwner = {};
  for (const issue of issues) {
    const owner = issue.assignees?.[0]?.login ?? issue.assignee?.login ?? 'unassigned';
    byOwner[owner] = (byOwner[owner] ?? 0) + estimateDays(issue, defaultDays);
  }
  const days = Object.values(byOwner).reduce((a, b) => Math.max(a, b), 0);
  return { days, byOwner };
}

/**
 * @returns {{status:'done'|'ok'|'risk'|'slip', slack:number, daysLeft:number, work:number, byOwner:object}}
 */
export function milestoneStatus({ todayYmd, dueYmd, issues, cfg }) {
  const daysLeft = workingDaysLeft(todayYmd, dueYmd, cfg.workingDays, cfg.holidays);
  const { days: work, byOwner } = workLeft(issues, cfg.defaultEstimateDays);
  const slack = daysLeft - work;
  let status = 'ok';
  if (issues.length === 0) status = 'done';
  else if (slack < 0) status = 'slip';
  else if (slack <= cfg.atRiskSlack) status = 'risk';
  return { status, slack, daysLeft, work, byOwner };
}

/** '5 Dec 2026' */
export function prettyDate(ymd) {
  const d = new Date(toUtc(ymd));
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${d.getUTCDate()} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

export function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}
