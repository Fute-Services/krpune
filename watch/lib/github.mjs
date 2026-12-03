/** Minimal GitHub REST client. No dependencies; Node 22 has fetch. */

export function createGitHub({ repo, token, dryRun = false, log = console.log }) {
  const base = `https://api.github.com/repos/${repo}`;

  async function request(method, path, body) {
    const res = await fetch(path.startsWith('http') ? path : base + path, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'project-watch',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30000),
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (!res.ok) {
      const err = new Error(`GitHub ${method} ${path} -> ${res.status} ${data?.message ?? ''}`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  /** Reads are always real. Writes are skipped and logged in a dry run. */
  async function write(method, path, body, describe) {
    if (dryRun) {
      log(`  [dry run] would ${describe}`);
      return { number: 0, html_url: '(dry run)', dryRun: true };
    }
    return request(method, path, body);
  }

  return {
    repo,
    dryRun,
    get: (path) => request('GET', path),
    write,
  };
}
