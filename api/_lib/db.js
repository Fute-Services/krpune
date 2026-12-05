/**
 * Neon Postgres over HTTP, with no driver.
 *
 * The functions in api/ have no dependencies of their own: Vercel installs
 * packages only for web/ (see installCommand in vercel.json). Neon's HTTP
 * endpoint takes one SQL statement per POST, which is all this needs. The
 * request shape is the one @neondatabase/serverless sends.
 *
 * DATABASE_URL is added to the project by the Vercel Neon integration.
 */

export class DbNotConfigured extends Error {}

function connectionString() {
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!url) throw new DbNotConfigured('DATABASE_URL is not set. Connect a Neon database to the Vercel project.');
  return url;
}

function endpointFor(url) {
  // ep-xyz-123.ap-southeast-1.aws.neon.tech -> api.ap-southeast-1.aws.neon.tech
  const host = new URL(url).hostname.replace(/^[^.]+\./, 'api.');
  return `https://${host}/sql`;
}

/** Runs one statement. Returns the rows as plain objects. */
export async function sql(query, params = []) {
  const url = connectionString();
  const res = await fetch(endpointFor(url), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Neon-Connection-String': url },
    body: JSON.stringify({ query, params }),
    signal: AbortSignal.timeout(10000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Database error (HTTP ${res.status}): ${body.message ?? 'no message'}`);
  return body.rows ?? [];
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS notifications (
     id          BIGSERIAL PRIMARY KEY,
     key         TEXT NOT NULL,
     kind        TEXT NOT NULL,
     level       TEXT NOT NULL,
     title       TEXT NOT NULL,
     body        TEXT NOT NULL DEFAULT '',
     url         TEXT,
     created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS notifications_created ON notifications (created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS push_subscriptions (
     endpoint    TEXT PRIMARY KEY,
     p256dh      TEXT NOT NULL,
     auth        TEXT NOT NULL,
     label       TEXT NOT NULL DEFAULT '',
     created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
     last_ok_at  TIMESTAMPTZ,
     failures    INT NOT NULL DEFAULT 0
   )`,
  `CREATE TABLE IF NOT EXISTS deliveries (
     id               BIGSERIAL PRIMARY KEY,
     notification_id  BIGINT,
     channel          TEXT NOT NULL,
     target           TEXT NOT NULL,
     ok               BOOLEAN NOT NULL,
     detail           TEXT NOT NULL DEFAULT '',
     at               TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE TABLE IF NOT EXISTS login_attempts (
     ip  TEXT NOT NULL,
     at  TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS login_attempts_ip ON login_attempts (ip, at)`,
];

let ready = null;

/** Creates the tables on first use, once per function instance. */
export function ensureSchema() {
  ready ??= (async () => {
    for (const statement of SCHEMA) await sql(statement);
  })().catch((err) => {
    ready = null; // try again on the next request
    throw err;
  });
  return ready;
}
