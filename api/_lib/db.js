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
  // Several projects share one server: each row says which it came from.
  `ALTER TABLE notifications ADD COLUMN IF NOT EXISTS project TEXT NOT NULL DEFAULT ''`,
  // The dashboard: every alert's owner, action, resolve-by time, impact and
  // acknowledgement, kept up to date by the watcher on every run.
  `CREATE TABLE IF NOT EXISTS watch_issues (
     project           TEXT NOT NULL,
     number            INT NOT NULL,
     key               TEXT NOT NULL,
     url               TEXT,
     title             TEXT NOT NULL,
     level             TEXT NOT NULL,
     check_name        TEXT NOT NULL DEFAULT '',
     owner             TEXT NOT NULL DEFAULT '',
     assignees         TEXT NOT NULL DEFAULT '',
     action            TEXT NOT NULL DEFAULT '',
     impact            TEXT NOT NULL DEFAULT '',
     what              TEXT NOT NULL DEFAULT '',
     opened_at         TIMESTAMPTZ NOT NULL,
     resolve_by        TIMESTAMPTZ,
     resolved_at       TIMESTAMPTZ,
     acked_by          TEXT,
     acked_at          TIMESTAMPTZ,
     ack_source        TEXT,
     escalated         BOOLEAN NOT NULL DEFAULT false,
     reminders         INT NOT NULL DEFAULT 0,
     last_reminder_at  TIMESTAMPTZ,
     drill             BOOLEAN NOT NULL DEFAULT false,
     updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
     PRIMARY KEY (project, number)
   )`,
  `CREATE TABLE IF NOT EXISTS watch_milestones (
     project     TEXT NOT NULL,
     number      INT NOT NULL,
     title       TEXT NOT NULL,
     due         DATE NOT NULL,
     url         TEXT,
     open_tasks  INT NOT NULL DEFAULT 0,
     work_days   REAL NOT NULL DEFAULT 0,
     days_left   INT NOT NULL DEFAULT 0,
     slack       REAL NOT NULL DEFAULT 0,
     status      TEXT NOT NULL,
     updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
     PRIMARY KEY (project, number)
   )`,
  // One row per watcher run, so the dashboard can show that the watcher
  // itself is alive and how often it really runs.
  `CREATE TABLE IF NOT EXISTS watch_runs (
     id         BIGSERIAL PRIMARY KEY,
     project    TEXT NOT NULL,
     repo       TEXT NOT NULL DEFAULT '',
     site_url   TEXT NOT NULL DEFAULT '',
     ran_at     TIMESTAMPTZ NOT NULL,
     trigger    TEXT NOT NULL DEFAULT '',
     checks     TEXT NOT NULL DEFAULT '[]',
     milestones_configured INT NOT NULL DEFAULT 0
   )`,
  `CREATE INDEX IF NOT EXISTS watch_runs_project ON watch_runs (project, ran_at DESC)`,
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
