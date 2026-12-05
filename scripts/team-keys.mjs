#!/usr/bin/env node
/**
 * Prints fresh secrets for the team notifications server (api/). Paste them
 * into Vercel -> Project -> Settings -> Environment Variables. Run once.
 *
 *   node scripts/team-keys.mjs
 *
 * WATCH_INGEST_SECRET must also be added to GitHub -> Settings -> Secrets ->
 * Actions with the same value, so the watcher can post alerts.
 */
import { randomBytes } from 'node:crypto';
import { generateVapidKeys } from '../api/_lib/webpush.js';

const vapid = generateVapidKeys();
const lines = {
  VAPID_PUBLIC_KEY: vapid.publicKey,
  VAPID_PRIVATE_KEY: vapid.privateKey,
  TEAM_SESSION_SECRET: randomBytes(32).toString('base64url'),
  WATCH_INGEST_SECRET: randomBytes(32).toString('base64url'),
};
for (const [k, v] of Object.entries(lines)) console.log(`${k}=${v}`);
console.log('\nAlso set by hand: TEAM_PIN, VAPID_SUBJECT (mailto:you@company), and the WHATSAPP_* values (see api/README.md).');
