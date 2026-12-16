# Project Watch

Watches the project around the clock and tells people what needs doing: what
happened, what to do, who owns it, and what it does to the deadline.

It runs on GitHub Actions (`.github/workflows/project-watch.yml`) every 5
minutes, straight after every production deploy, and after the web checks
finish. There is no server and no database. It has no dependencies: plain
Node 22.

The design document is `docs/project-watch-architecture-plan.pdf`. This first
version differs from it in one way: instead of a separate Vercel service with
Postgres, it runs here on GitHub Actions and keeps its state in GitHub issues.
That needs no new account and no paid plan. The checks, the deadline maths and
the notification rules are the ones in the plan.

## What it checks

| Check | Alert when | Level |
|---|---|---|
| `site` | the home page, `sw.js` or the web manifest fails 3 times in a row | critical |
| `media` | a file in the media manifest is missing, is a Git LFS pointer, or has the wrong size on the live site | critical |
| `deploy` | the latest production deploy failed | critical |
| `deploy` | `main` has a commit older than 30 minutes that is not live | action |
| `ci` | the "Web checks" workflow is failing on `main` | action |
| `sync` | a file that exists in both `web/src` and `desktop/src` was changed in only one | action |
| `deadlines` | a milestone is at risk, will be late, or is overdue | action |
| `keys` | the Groq or ElevenLabs key is rejected (daily, only if the secret is set) | action |

## What every alert says

| Field | Where it comes from |
|---|---|
| **Owner** | the check names a role (`Web developer`); `people.owners` maps it to GitHub users, who are assigned. Milestone alerts are owned by whoever has open tasks in the milestone. |
| **Action** | the check's "Do this" line |
| **Resolve by** | fixed when the alert opens: `resolveWithin.critical` (hours, round the clock) or `resolveWithin.action` (working days, by `endOfDay`). A milestone alert must be fixed by the milestone's own date. |
| **Delivery impact** | what the problem costs on its own, plus the nearest milestone it threatens. With no milestone set it says so. |

## Follow-up and acknowledgement

Acknowledging an alert means a reply on its issue, the `watch:ack` label, or
**I am on it** on the team dashboard (`/team`). A team-page acknowledgement is
copied to the issue as a comment and the label on the next run.

| | Critical | Action needed |
|---|---|---|
| Reminder | every 30 min until acknowledged | each morning (with the digest) until acknowledged |
| No acknowledgement | the lead is told after 1 hour | stays in the morning reminder |
| Past its resolve-by time | labelled `watch:overdue`, owners and lead told once | same, and the morning reminder continues even if acknowledged |
| Fixed | closed with "Resolved", noting how late it was | same |

### Showing it: the drill

`node watch/run.mjs drill`, or Actions -> Project Watch -> Run workflow ->
mode `drill`, opens a practice critical alert labelled `watch:drill`. On the
following runs it reminds every 5 minutes, escalates to the lead after 10,
turns overdue after 20 and resolves itself after 30 (`drill` in the config).
It reaches every channel a real alert does. It needs runs every few minutes,
so start the 5-minute trigger first (see "Running every 5 minutes"), or press
Run workflow by hand between steps.

## Where the alerts go

Each problem is **one GitHub issue** labelled `project-watch`. GitHub emails the
people assigned to it (`people.assignees` in the config). The same problem is
never opened twice.

- **Critical**: repeats on the issue every 30 minutes until someone replies on
  it or adds the `watch:ack` label. After 1 hour with no reply the lead
  (`people.lead`) is mentioned.
- **Action**: opened once. It is listed again in each morning's digest.
- **Fixed**: the issue gets a "Resolved" comment and is closed by the watcher.
  An issue is only closed when its check ran and passed; a check that could not
  run closes nothing.
- **Daily digest**: the first run after 09:30 India time (`notify.digestAt`),
  as a new comment on one long-lived issue. It has no cron of its own, so a
  late or dropped GitHub run cannot push it hours back.

**Team bell, web push and WhatsApp**: with `WATCH_INGEST_SECRET` set, every
alert change and the digest also go to the team server (`api/` in this repo,
on Vercel). It keeps the list behind the bell at `/team` and sends browser
push and WhatsApp. See `api/README.md`. `WATCH_NOTIFY_URL` overrides the
address, which defaults to `siteUrl` + `/api/watch/event`.

Telegram is optional. With the two secrets below set, every alert also goes to
a Telegram chat. At night (22:00 to 08:00) only critical alerts are pushed.

## Deadlines

The committed delivery dates are in `watch.config.json`:

```json
"milestones": [
  { "title": "Client demo", "due": "2027-01-08", "description": "Walkthrough for the client" }
]
```

Each run creates any that are missing as **GitHub milestones** and corrects
their due date if someone changed it on GitHub; the config is the commitment.
Tasks are the open issues filed in the milestone.

```
slack = working days left (today and the due date both count)
        - days of work still open
```

- Estimate per task: a label like `est:2d` or `est:0.5d`. No label means 1 day.
- Work is added up per assignee and the busiest person counts, because two
  people can work at the same time.
- slack 2 or more: on track. 0 or 1: **at risk**. Below 0: **will be late** by
  that many working days.
- A critical live problem marks the nearest milestone as at risk right away.

Working days, holidays and the thresholds are in `watch.config.json`.

## Setup

1. Merge this to `main`. Scheduled workflows only run from the default branch.
2. Check `people.assignees` and `people.lead` in `watch/watch.config.json`.
   They are GitHub usernames and must have access to the repository.
3. Create milestones with due dates and put the open tasks in them.
4. Optional secrets (Settings -> Secrets and variables -> Actions):

| Secret | What for |
|---|---|
| `WATCH_TELEGRAM_BOT_TOKEN` | bot token from @BotFather |
| `WATCH_TELEGRAM_CHAT_ID` | the chat or group that gets the alerts |
| `WATCH_TELEGRAM_LEAD_CHAT_ID` | where "nobody responded" goes; defaults to the chat above |
| `WATCH_GROQ_API_KEY` | lets the AI reword alerts, and is checked daily |
| `WATCH_ELEVENLABS_API_KEY` | checked daily |
| `WATCH_INGEST_SECRET` | sends alerts to the team server (bell, web push, WhatsApp). Same value as in Vercel |

Use keys made for the watcher, not the ones shipped in the web bundle.

## The AI step

Code decides whether there is an alert, its level, and the deadline impact. If
`WATCH_GROQ_API_KEY` is set, the model only rewords the "what happened" and
"do this" lines. Its answer is dropped unless it contains exactly the same
numbers as the original, so it cannot change a size, a date or a commit. With no
key the plain wording is used.

## Running every 5 minutes

GitHub's own schedule is best-effort. Measured in December 2026, the
`*/5` schedule started only **1 to 4 runs a day**, not 288. So the team server
has `/api/watch/tick`, which starts a run through `workflow_dispatch`; any
timer calls it every 5 minutes:

1. Create a fine-grained GitHub token: repository access to the watched
   repositories, permission **Actions: read and write**. Nothing else.
2. In Vercel add `GITHUB_DISPATCH_TOKEN` (that token), `CRON_SECRET` (a long
   random string), and `WATCH_REPOS` if there is more than one repository.
3. Point a timer at `https://krc-pune.vercel.app/api/watch/tick` every 5
   minutes with the header `Authorization: Bearer <CRON_SECRET>`: Vercel Cron
   on a Pro plan, or a free service such as cron-job.org. The caller holds
   only the cron secret, which can do nothing but start a watcher run.

The team dashboard shows when the watcher last ran and how many runs there
were in 24 hours, so a stalled schedule is visible.

## Running it by hand

```bash
node watch/run.mjs --dry-run          # print what would happen, change nothing
node watch/run.mjs digest --dry-run   # the same, plus the daily summary
node --test watch/test/watch.test.mjs watch/test/threads.test.mjs
```

Set `GITHUB_TOKEN` first (`export GITHUB_TOKEN=$(gh auth token)`), otherwise
GitHub's anonymous rate limit runs out quickly. From the Actions tab, "Run
workflow" offers the same two modes and a dry-run switch.

## Using it for another project

No new code. In the new project's repository:

1. Copy `watch/` and `.github/workflows/project-watch.yml`.
2. Edit `watch.config.json`: `project` (the name shown on the dashboard),
   `repo`, `siteUrl`, the paths under `site`, the media manifest, `people`
   (owners and lead), `milestones`, and the `sync` folders (or remove the
   `sync` block's folders if there is only one app).
3. Add the `WATCH_INGEST_SECRET` repository secret (the same value as the
   team server's), so its alerts land on the same `/team` dashboard, which
   has a project filter.
4. Add the repository to `WATCH_REPOS` in Vercel so the 5-minute tick starts it.

`WATCH_CONFIG=/path/to/config.json` points the watcher at a different
config file.

## Things to know

- GitHub can start scheduled runs late, and stops scheduled workflows in a
  public repository after 60 days without a commit. An outage is noticed within
  about 5 to 15 minutes, not instantly.
- `sync.baseline` is the commit the comparison starts from. Changes before it
  are ignored, because the two apps had already drifted apart by then.
- Exact media sizes are only compared when the live site was built from the
  same commit as `main`. While a deploy is in flight only the LFS-pointer rule
  applies, so a half-finished deploy does not raise a false alarm.
- The in-app bell, web push and WhatsApp live in `api/` (see `api/README.md`).
  If that server is down, the GitHub issue and Telegram still go out.
