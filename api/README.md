# Team notifications server

Takes every alert from Project Watch (`watch/`) and gets it to the team three
ways:

- **In-app bell**: `/team`, a page behind the team PIN that lists every alert,
  with an unread count. It is a separate page from the kiosk app
  (`web/team.html`), so kiosk visitors never see it.
- **Web push**: phone, tablet or computer notifications, even with the page
  closed.
- **WhatsApp**: through Meta's WhatsApp Cloud API.

These are Vercel Functions in the same project as the site, with no
dependencies (plain Node, `node:crypto`). Data is kept in Neon Postgres. The
tables are created on first use.

```
watch/run.mjs (GitHub Actions)
   │  POST /api/watch/event   (Bearer WATCH_INGEST_SECRET)
   ▼
api/watch/event.js ── save ──► Neon: notifications
   │ if push allowed (quiet hours are decided by the watcher)
   ├──► every push subscription (web push, VAPID)
   └──► WhatsApp numbers by level (template message)

watch/run.mjs ──► api/watch/state.js   GET: team-page acknowledgements to copy to GitHub
                                      POST: every open alert, milestones, checks (each run)
timer (5 min) ──► api/watch/tick.js    starts a watcher run via workflow_dispatch

/team page ──► api/team/login.js          PIN -> 30-day token
           ──► api/team/issues.js         the dashboard; "I am on it"
           ──► api/team/notifications.js  the bell's list
           ──► api/team/push.js           subscribe / unsubscribe / test
```

## The dashboard

`/team` opens on the dashboard: how many alerts are open, overdue, not
acknowledged and resolved (30 days); each alert's owner, action, resolve-by
time and delivery impact, with **I am on it**; the committed milestones; and
when each project's watcher last ran. Several projects can report to the same
server; the page then shows a project filter. Tables: `watch_issues`,
`watch_milestones`, `watch_runs`, created on first use.

## Who gets what

| Event | Bell | Push | WhatsApp | Email |
|---|---|---|---|---|
| Critical alert opened, updated, or repeated every 30 min | yes | yes, any hour | everyone listed | everyone, when opened |
| Action alert opened or updated | yes | yes, except 22:00–08:00 | `all` numbers, except 22:00–08:00 | no |
| No response for 1 hour | yes | yes | `lead` numbers | `lead` |
| Past its resolve-by time (overdue) | yes | yes, except at night unless critical | `lead` and `all` numbers | everyone |
| Action item still open, each morning | yes | yes | `all` numbers | no |
| Someone acknowledged it | yes | no | no | no |
| Resolved | yes | yes, except at night unless critical | as for the alert's level | no |
| Daily digest, 09:30 | yes | yes | no (too long for a template) | everyone |

## Setup

### 1. Database
Vercel → the project → **Storage** → **Create Database** → **Neon** → connect it
to the project. This adds `DATABASE_URL`.

### 2. Secrets
Run once, then paste the output into Vercel → Settings → Environment Variables
(Production):

```bash
node scripts/team-keys.mjs
```

| Variable | What |
|---|---|
| `TEAM_PIN` | the PIN for `/team`. Use 6+ digits. Eight wrong tries lock that IP out for 15 minutes. |
| `TEAM_SESSION_SECRET` | from the script. Changing it signs everyone out. |
| `WATCH_INGEST_SECRET` | from the script. **Also add it to GitHub** → Settings → Secrets and variables → Actions, with the same name and value. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | from the script. Changing them breaks every existing push subscription. |
| `VAPID_SUBJECT` | `mailto:` plus a team email address. Push services contact this address if something goes wrong. |
| `GITHUB_DISPATCH_TOKEN`, `CRON_SECRET`, `WATCH_REPOS` | for the 5-minute trigger, `api/watch/tick.js`. See "Running every 5 minutes" in `watch/README.md`. |

Redeploy after adding variables.

### 3. Turn on push on each device
Open `https://krc-pune.vercel.app/team`, enter the PIN, then tap **Turn on**
and **Test**.
- Android, Windows, Mac: works in Chrome, Edge and Firefox. Safari on Mac also works.
- iPhone and iPad (iOS 16.4+): Safari → Share → **Add to Home Screen**, then
  open **KRC Alerts** from the Home Screen and turn it on there. Apple allows
  push only for Home Screen apps.

### 4. WhatsApp (Meta Cloud API)
1. Create a Meta Business account (business.facebook.com) and complete
   business verification.
2. At developers.facebook.com create an app (type Business) and add the
   **WhatsApp** product. Add a phone number that is not used in any WhatsApp
   app, and verify it.
3. In WhatsApp Manager → Message templates, create this template:
   - Name: `project_watch_alert` · Category: **Utility** · Language: English (`en`)
   - Body:
     ```
     Project Watch alert: {{1}}
     Problem: {{2}}
     What to do: {{3}}
     Details: {{4}}
     Please reply on the GitHub issue once you are on it.
     ```
   - Sample values: `KRC Pune - Critical` / `The live site is down` /
     `Check the latest Vercel deploy` / `https://github.com/Fute-Services/krpune/issues/1`
4. Create a System User (Business settings → Users → System users), give it
   the app and the WhatsApp account, and generate a **permanent token** with
   `whatsapp_business_messaging`.
5. Add to Vercel:

| Variable | What |
|---|---|
| `WHATSAPP_TOKEN` | the permanent token |
| `WHATSAPP_PHONE_NUMBER_ID` | from the WhatsApp → API Setup page (not the phone number itself) |
| `WHATSAPP_RECIPIENTS` | `+919812345678:all,+919800000000:critical,+919811111111:lead` |
| `WHATSAPP_TEMPLATE` | optional, default `project_watch_alert` |
| `WHATSAPP_TEMPLATE_LANG` | optional, default `en` |
| `WHATSAPP_API_VERSION` | optional, default `v23.0` |

`all` gets every alert that is pushed, `critical` gets critical alerts only,
and `lead` gets critical alerts plus "no response". Each message costs a
small per-message fee from Meta (utility category).

Reminders, "no response" and overdue messages speak to a person by name
("Yogesh, the deadline for ... has passed"). When the watcher has a Groq key
(`WATCH_GROQ_API_KEY`), the AI writes that note; it is kept only if every
date, time and duration and the alert's title are unchanged, otherwise the
fixed wording is sent. Names come from `people.names` in
`watch/watch.config.json`.

### 5. Email (Resend)

1. Create a Resend account and an API key with "Sending access".
2. Add the sending domain (for example `alerts.futeservices.com`) under
   Domains and put the DNS records it shows at the domain's DNS host. Until
   the domain is verified, Resend only sends from `onboarding@resend.dev` to
   the address the account was created with.
3. Set in Vercel:

| Variable | Value |
|---|---|
| `RESEND_API_KEY` | the API key |
| `EMAIL_FROM` | `Project Watch <watch@alerts.futeservices.com>` |
| `EMAIL_RECIPIENTS` | `dev@futeservices.com:all,lead@futeservices.com:lead` |
| `SITE_URL` | optional, adds a link to the team dashboard |

Email is sent for the daily digest, new critical alerts, overdue alerts (to
everyone) and "no response" (to `lead`). Quiet hours do not hold email back.
The free plan's 100 emails a day is far above this.

## Checking it

```bash
node --test test/api.test.mjs                  # encryption, tokens, routing rules
node watch/run.mjs --dry-run                   # shows "would send to the team server"
```

To send a real event by hand:

```bash
curl -X POST https://krc-pune.vercel.app/api/watch/event \
  -H "Authorization: Bearer $WATCH_INGEST_SECRET" -H "Content-Type: application/json" \
  -d '{"kind":"opened","level":"action","title":"Test alert","body":"Sent by hand.","project":"KRC Pune"}'
```

The answer says how many devices and WhatsApp numbers it reached. Every
attempt is logged in the `deliveries` table.

## Notes

- Nothing secret ships to the browser. The PIN, the tokens and every key stay
  in server environment variables. The kiosk's `VITE_` keys are a different
  matter (see `web/.env.example`).
- The `/team` worker (`web/public/team-sw.js`, scope `/team`) is separate from
  the kiosk's offline worker (`sw.js`) and has no fetch handler, so it cannot
  affect the kiosk or its caches.
- When a browser drops a subscription (HTTP 404 or 410 from the push service),
  the server deletes it.
- Desktop (Electron) is not involved. `web/src/team/` exists only in web/.
