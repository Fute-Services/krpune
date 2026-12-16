/**
 * A practice alert, to show the whole alert flow to the team or to
 * management without breaking anything:
 *
 *   node watch/run.mjs drill     (or "drill" under Run workflow in Actions)
 *
 * It opens a critical alert labelled `watch:drill`, then on the following
 * runs, on a faster clock than a real one:
 *   reminder every `repeatMinutes` until someone acknowledges it,
 *   escalation to the lead after `escalateAfterMinutes` with no answer,
 *   overdue (and escalated again) after `resolveWithinMinutes`,
 *   resolved by itself after `resolveAfterMinutes`.
 * It reaches every channel a real critical alert does.
 */

export const DRILL_LABEL = 'watch:drill';

export function drillTimings(cfg) {
  return {
    repeatMinutes: 5, escalateAfterMinutes: 10, resolveWithinMinutes: 20, resolveAfterMinutes: 30,
    ...(cfg.drill ?? {}),
  };
}

export function drillFinding(cfg) {
  const t = drillTimings(cfg);
  return {
    check: 'drill', key: 'drill', level: 'critical', drill: true,
    title: 'DRILL: practice alert (nothing is broken)',
    what: `This is a practice alert to show how Project Watch follows up. It repeats every ${t.repeatMinutes} min until someone acknowledges it, goes to the lead after ${t.escalateAfterMinutes} min with no answer, is marked overdue after ${t.resolveWithinMinutes} min, and closes by itself after ${t.resolveAfterMinutes} min.`,
    todo: 'Tap "I am on it" on the team page, or reply on this issue, and watch the reminders stop.',
    impact: 'None. This is a drill and no delivery date is affected.',
    owner: 'Web developer',
    url: cfg.siteUrl + '/team',
  };
}

/**
 * What the drill check reports on this run.
 * `start`: the run was asked to begin a drill. `openIssue`: an open drill alert, if any.
 */
export function drillCheck(cfg, { start, openIssue, openedIso, now }) {
  const t = drillTimings(cfg);
  if (!openIssue) {
    return start
      ? { name: 'drill', ran: true, findings: [drillFinding(cfg)], info: { started: true } }
      : { name: 'drill', ran: false, findings: [], info: { reason: 'no drill running' } };
  }
  const ageMin = (now.getTime() - Date.parse(openedIso ?? openIssue.created_at)) / 60000;
  const over = ageMin >= t.resolveAfterMinutes;
  return { name: 'drill', ran: true, findings: over ? [] : [drillFinding(cfg)], info: { ageMin } };
}
