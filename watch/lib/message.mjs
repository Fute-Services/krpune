/**
 * Turns a finding into the message people read.
 *
 * The facts (what, deadline impact, owner) are decided by code before this
 * file is reached. The optional AI step only rewords "what happened" and "do
 * this" so they read naturally. Its output is thrown away unless every number
 * in the original is still there and no new number has appeared, so it cannot
 * invent a date, a size or an alert.
 */

export const LEVEL_LABEL = { critical: 'URGENT', action: 'Action needed', info: 'Info' };

export function render(finding, cfg, wording = {}) {
  const what = wording.what ?? finding.what;
  const todo = wording.todo ?? finding.todo;
  const lines = [
    `${cfg.project} - ${LEVEL_LABEL[finding.level]}`,
    finding.title,
    '',
    what,
    `Do this: ${todo}`,
    `Owner: ${finding.ownerText ?? finding.owner}`,
  ];
  if (finding.resolveByText) lines.push(`Resolve by: ${finding.resolveByText}`);
  if (finding.impact) lines.push(`Deadline impact: ${finding.impact}`);
  return lines.join('\n');
}

/** Markdown version for the GitHub issue body. */
export function renderIssue(finding, cfg, wording = {}) {
  const what = wording.what ?? finding.what;
  const todo = wording.todo ?? finding.todo;
  const lines = [
    what,
    '',
    `**Do this:** ${todo}`,
    `**Owner:** ${finding.ownerText ?? finding.owner}`,
  ];
  if (finding.resolveByText) lines.push(`**Resolve by:** ${finding.resolveByText}`);
  if (finding.impact) lines.push(`**Deadline impact:** ${finding.impact}`);
  if (finding.url) lines.push('', `Link: ${finding.url}`);
  return lines.join('\n');
}

/** Every run of digits, as written. "104.9", "5", "14:05", "52608fd" -> digits only. */
export function numbersIn(text) {
  return (text.match(/\d+(?:[.:]\d+)*/g) ?? []).sort();
}

/** True when the reworded text keeps exactly the same numbers as the original. */
export function sameFacts(original, reworded) {
  const a = numbersIn(original);
  const b = numbersIn(reworded);
  return a.length === b.length && a.every((n, i) => n === b[i]);
}

export function parseWording(reply) {
  const what = /^WHAT:\s*(.+)$/im.exec(reply)?.[1]?.trim();
  const todo = /^DO:\s*(.+)$/im.exec(reply)?.[1]?.trim();
  return what && todo ? { what, todo } : null;
}

/**
 * Asks the model to reword the finding. Returns {} (meaning "use the original")
 * when there is no key, the call fails, or the reply changes any fact.
 */
export async function reword(finding, cfg, { apiKey = process.env.GROQ_API_KEY, log = () => {} } = {}) {
  if (!apiKey) return {};
  const prompt =
    'Rewrite the two lines below for a busy teammate reading on a phone. Plain, simple English. ' +
    'Keep every number, date, time, file name, commit id and quoted name exactly as written. ' +
    'Do not add any fact, number or advice that is not there. One or two short sentences per line. ' +
    'Reply with exactly two lines, starting with "WHAT:" and "DO:".\n\n' +
    `WHAT: ${finding.what}\nDO: ${finding.todo}`;
  try {
    const res = await fetch(cfg.ai.endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: cfg.ai.model,
        temperature: 0.2,
        max_tokens: 400,
        messages: [{ role: 'user', content: prompt }],
      }),
      signal: AbortSignal.timeout(cfg.ai.timeoutMs),
    });
    if (!res.ok) { log(`  AI wording skipped (HTTP ${res.status})`); return {}; }
    const data = await res.json();
    const wording = parseWording(data.choices?.[0]?.message?.content ?? '');
    if (!wording) { log('  AI wording skipped (reply not in the expected shape)'); return {}; }
    const original = `${finding.what}\n${finding.todo}`;
    const candidate = `${wording.what}\n${wording.todo}`;
    if (!sameFacts(original, candidate) || candidate.length > original.length * 2 + 200) {
      log('  AI wording rejected (it changed a number or grew too long)');
      return {};
    }
    return wording;
  } catch (err) {
    log(`  AI wording skipped (${err.name})`);
    return {};
  }
}

/**
 * Follow-up messages: the reminder, "no response" and overdue notes that go
 * to a person by name ("Yogesh, the deadline for ... has passed").
 *
 * plainNudge() is the fixed wording and always works. nudge() asks the model
 * to write the same note in a warmer, more human voice, and keeps the model's
 * version only when it has exactly the same numbers (times, dates, durations)
 * as the fixed one, so it cannot move a deadline or invent one.
 */
export function personName(login, cfg) {
  if (!login) return null;
  return cfg.people?.names?.[login] ?? `@${login}`;
}

function ownerNames(e, cfg) {
  const owners = e.finding?.ownerLogins ?? cfg.people?.owners?.[e.finding?.owner] ?? [];
  return owners.map((l) => personName(l, cfg)).join(', ');
}

export function nudgeAddressee(e, cfg) {
  // "No response" goes to the lead; everything else talks to the owners.
  if (e.type === 'escalated') return personName(cfg.people?.lead, cfg) ?? 'Team';
  const owners = e.finding?.ownerLogins ?? cfg.people?.owners?.[e.finding?.owner] ?? [];
  return owners.map((l) => personName(l, cfg)).join(', ') || 'Team';
}

export function plainNudge(e, cfg) {
  const f = e.finding;
  const who = nudgeAddressee(e, cfg);
  const by = f.resolveByText ? ` It has to be fixed by ${f.resolveByText}.` : '';
  if (e.type === 'overdue') {
    return `${who}, the deadline for "${f.title}" has passed. It had to be fixed by ${f.resolveByText ?? 'its resolve-by time'} ` +
      `and is still open after ${e.openFor}. Please fix it today, or tell the lead what is blocking you.`;
  }
  if (e.type === 'escalated') {
    return `${who}, nobody has picked up "${f.title}" in ${e.openFor}. The owner is ${ownerNames(e, cfg) || f.owner}.${by} ` +
      'Please assign it or call the owner now.';
  }
  return `${who}, "${f.title}" is still open after ${e.openFor}.${by} ` +
    'Please fix it, or tap "I am on it" on the team page so everyone knows you have it.';
}

export async function nudge(e, cfg, { apiKey = process.env.GROQ_API_KEY, log = () => {} } = {}) {
  const plain = plainNudge(e, cfg);
  if (!apiKey || !cfg.ai) return plain;
  const tone = {
    reminder: 'a friendly but firm nudge: the task is still open',
    escalated: 'an urgent note to the team lead: nobody has picked the task up',
    overdue: 'a serious note: the deadline was missed',
  }[e.type] ?? 'a short note';
  // The model gets the facts and the plain version, and writes its own words.
  // Copying the plain version back is allowed; changing a fact is not.
  const prompt =
    `You are the project manager. Write a WhatsApp message to ${nudgeAddressee(e, cfg)}: ${tone}. ` +
    'Sound like a real person who cares about the delivery date, not a system: vary the wording, be direct, be polite. ' +
    'Start with their name. 2 or 3 short sentences in plain, simple English. No emoji, no greeting line, no sign-off. ' +
    'Use every fact below exactly as written (numbers, dates, times, durations and the quoted title, character for character). ' +
    'Do not add any other number, date, deadline or consequence. Reply with the message only.\n\n' +
    `Facts, written plainly:\n${plain}`;
  try {
    const res = await fetch(cfg.ai.endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: cfg.ai.model, temperature: 0.8, max_tokens: 1200, reasoning_effort: 'low',
        messages: [{ role: 'user', content: prompt }],
      }),
      signal: AbortSignal.timeout(cfg.ai.timeoutMs),
    });
    if (!res.ok) { log(`  AI note skipped (HTTP ${res.status})`); return plain; }
    const data = await res.json();
    const text = (data.choices?.[0]?.message?.content ?? '').trim().replace(/^"|"$/g, '');
    if (!text || !sameFacts(plain, text) || text.length > plain.length * 2 + 100 || !text.includes(e.finding.title)) {
      log('  AI note rejected (it changed a fact or the title)');
      return plain;
    }
    return text;
  } catch (err) {
    log(`  AI note skipped (${err.name})`);
    return plain;
  }
}
