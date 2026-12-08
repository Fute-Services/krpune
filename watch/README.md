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

Deadlines come from **GitHub milestones with a due date**. Tasks are the open
issues in the milestone.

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

Copy `watch/` and the workflow, then edit `watch.config.json`: `project`,
`repo`, `siteUrl`, the paths under `site`, the media manifest, and the `sync`
folders. `WATCH_CONFIG=/path/to/config.json` points the watcher at a different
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
