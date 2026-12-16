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
