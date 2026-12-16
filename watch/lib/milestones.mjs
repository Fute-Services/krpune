/**
 * Committed delivery dates, kept in watch.config.json under `milestones` so
 * they are reviewed like code, and copied to GitHub milestones (which the
 * deadline check reads, and where tasks are filed).
 *
 *   "milestones": [
 *     { "title": "Client demo", "due": "2027-01-08", "description": "..." }
 *   ]
 *
 * A milestone is created when it is missing and its due date is corrected
 * when someone changes it on GitHub: the config is the commitment. Milestones
 * that exist only on GitHub are left alone. Nothing is ever deleted.
 */

export function planMilestoneSync(wanted = [], existing = []) {
  const byTitle = new Map(existing.map((m) => [m.title.trim().toLowerCase(), m]));
  const ops = [];
  for (const w of wanted) {
    if (!w?.title || !/^\d{4}-\d{2}-\d{2}$/.test(w.due ?? '')) continue;
    const m = byTitle.get(w.title.trim().toLowerCase());
    // Midday UTC, so the date is the same in every time zone GitHub shows it in.
    const due_on = `${w.due}T12:00:00Z`;
    if (!m) {
      ops.push({ method: 'POST', path: '/milestones', body: { title: w.title, due_on, description: w.description ?? '' }, what: `create milestone "${w.title}" due ${w.due}` });
    } else if ((m.due_on ?? '').slice(0, 10) !== w.due || (m.state === 'closed' && w.reopen)) {
      ops.push({ method: 'PATCH', path: `/milestones/${m.number}`, body: { due_on, ...(w.reopen ? { state: 'open' } : {}) }, what: `set "${w.title}" due ${w.due}` });
    }
  }
  return ops;
}

export async function syncMilestones(cfg, gh, log) {
  const wanted = cfg.milestones ?? [];
  if (!wanted.length) return { name: 'milestones', ran: true, findings: [], info: { configured: 0 } };
  const existing = await gh.get('/milestones?state=all&per_page=100');
  const ops = planMilestoneSync(wanted, existing);
  for (const op of ops) {
    await gh.write(op.method, op.path, op.body, op.what);
    log(`  ${op.what}`);
  }
  return { name: 'milestones', ran: true, findings: [], info: { configured: wanted.length, changed: ops.length } };
}
