/**
 * Team access: a shared PIN, exchanged for a signed token.
 *
 * The kiosk login in web/src/lib/auth.ts is a client-side gate with the
 * password in the bundle. The team page is different: the PIN and the signing
 * secret live only here, on the server.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { sql } from './db.js';
import { HttpError } from './http.js';

const TOKEN_DAYS = 30;
const MAX_FAILURES = 8;
const FAILURE_WINDOW_MIN = 15;

function secret() {
  const s = process.env.TEAM_SESSION_SECRET;
  if (!s || s.length < 32) throw new HttpError(503, 'TEAM_SESSION_SECRET is not set (32+ characters).');
  return s;
}

const b64url = (buf) => Buffer.from(buf).toString('base64url');
// The PIN is part of the key, so changing TEAM_PIN signs every device out:
// that is how to lock out someone who has left the team.
const mac = (data) => createHmac('sha256', `${secret()}:${process.env.TEAM_PIN ?? ''}`).update(data).digest();

/** Compares two strings in constant time, whatever their lengths. */
export function sameSecret(a, b) {
  const key = 'compare';
  const x = createHmac('sha256', key).update(String(a)).digest();
  const y = createHmac('sha256', key).update(String(b)).digest();
  return timingSafeEqual(x, y);
}

export function issueToken(now = Date.now()) {
  const exp = now + TOKEN_DAYS * 24 * 3600 * 1000;
  const payload = b64url(JSON.stringify({ exp }));
  return { token: `${payload}.${b64url(mac(payload))}`, expiresAt: new Date(exp).toISOString() };
}

export function verifyToken(token, now = Date.now()) {
  const [payload, sig] = String(token ?? '').split('.');
  if (!payload || !sig) return false;
  const expected = mac(payload);
  const given = Buffer.from(sig, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return false;
  try {
    return JSON.parse(Buffer.from(payload, 'base64url').toString()).exp > now;
  } catch {
    return false;
  }
}

/** Throws 401 unless the request carries a valid team token. */
export function requireTeam(req) {
  const header = String(req.headers.authorization ?? '');
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!verifyToken(token)) throw new HttpError(401, 'Sign in with the team PIN.');
}

/** Throws 401 unless the request carries the watcher's shared secret. */
export function requireWatcher(req) {
  const expected = process.env.WATCH_INGEST_SECRET;
  if (!expected) throw new HttpError(503, 'WATCH_INGEST_SECRET is not set.');
  const header = String(req.headers.authorization ?? '');
  if (!header.startsWith('Bearer ') || !sameSecret(header.slice(7), expected)) {
    throw new HttpError(401, 'Bad watcher secret.');
  }
}

/**
 * Checks the PIN, with a lockout: a 6-digit PIN has a million values, so
 * without one it falls to a script in an afternoon.
 */
export async function checkPin(pin, ip) {
  const expected = process.env.TEAM_PIN;
  if (!expected) throw new HttpError(503, 'TEAM_PIN is not set.');

  const [{ n }] = await sql(
    `SELECT count(*)::int AS n FROM login_attempts WHERE ip = $1 AND at > now() - make_interval(mins => $2)`,
    [ip, FAILURE_WINDOW_MIN],
  );
  if (Number(n) >= MAX_FAILURES) {
    throw new HttpError(429, `Too many wrong PINs. Try again in ${FAILURE_WINDOW_MIN} minutes.`);
  }

  if (!sameSecret(String(pin ?? '').trim(), expected)) {
    await sql(`INSERT INTO login_attempts (ip) VALUES ($1)`, [ip]);
    // Keep the table from growing forever.
    await sql(`DELETE FROM login_attempts WHERE at < now() - interval '1 day'`);
    throw new HttpError(401, 'Wrong PIN.');
  }
  // A good PIN wipes this address's earlier typos.
  await sql(`DELETE FROM login_attempts WHERE ip = $1`, [ip]).catch(() => {});
}
