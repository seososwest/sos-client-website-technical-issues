# Triage dashboard on Railway

The full version, with both connector buttons working.

## What is here

| File | What it does |
|---|---|
| `server.js` | Serves the dashboard and proxies Semrush and Asana. Holds the tokens. No dependencies. |
| `index.html` | The dashboard. Same file that runs as a Claude artifact. |
| `Dockerfile` | Node 20 Alpine, runs as a non-root user, nothing to install |
| `railway.json` | Tells Railway to use the Dockerfile, and where the health check is |

## Why a server at all

The two buttons need credentials. A Semrush API key and an Asana token cannot live in a file the
browser downloads, because anyone who opens the page could read them and spend your API units or
write to your clients' projects.

So the browser calls this server, and the server calls Semrush and Asana. The tokens stay in
Railway's environment variables and never reach the page.

The same `index.html` works in both places. On load it checks: if it is inside Claude it uses your
connectors, otherwise it asks `/api/health` whether a backend is present. If neither, it disables
the two buttons and says why rather than failing silently.

## Deploy

1. Push this folder to a **private** Git repo. It contains client data.

2. railway.com, **New Project** > **Deploy from GitHub repo**, pick it.
   If this folder is not the repo root, set **Settings > Source > Root Directory** to its path.

3. **Variables**, add all four:

   | Variable | Value |
   |---|---|
   | `AUTH_USER` | e.g. `sos` |
   | `AUTH_PASS` | a real password. The server refuses to start without it. |
   | `SEMRUSH_API_KEY` | Semrush > Subscription Info > API units tab |
   | `ASANA_TOKEN` | Asana > Settings > Apps > Developer console > personal access token |

4. **Settings > Networking > Generate Domain.** Take the suggested port; Railway injects `PORT`.

The health check at `/healthz` is the only unauthenticated route, because Railway needs it to
confirm the container started.

## Checking it worked

Open the URL. Your browser asks for the username and password.

The orange notice at the top of the page tells you the state. No notice means both buttons are
live. A notice naming `SEMRUSH_API_KEY` or `ASANA_TOKEN` means that variable is missing and only
that button is off.

Then test with one row, not thirty: tick a single issue and press **Create in Asana**. The log
underneath shows the result with a link to the task.

## Whose Asana account

This is the real difference from the Claude artifact version.

In Claude, tasks are created as **the person clicking**, through their own connector. Here they are
created as **whoever owns the `ASANA_TOKEN`**, for everyone. Every task will show that person as
the creator regardless of who pressed the button.

If that matters, use a service account rather than a personal one. If it does not, a personal token
is fine, but remember the tasks are attributed to you.

## Cost

Semrush API units are spent by the **Refresh from Semrush** button, not by the server idling. A
refresh is two snapshot fetches, roughly 20,000 units. The button warns before it runs.

Railway bills on usage with no free tier. This container is idle almost all the time but does not
scale to zero by default.

## Updating the dashboard data

The issue data is baked into `index.html`. To refresh it, ask Claude for a new build, replace the
file, commit, push. Railway redeploys on its own.

Search Console uploads and baselines live in each viewer's browser and survive redeploys. They are
not shared between people. For team-wide state, use **Copy state for Claude** and have it baked
into the next build.

## If something fails

**Container exits immediately.** The first line of the deploy log is almost always the `AUTH_PASS`
guard.

**Buttons stay off with no notice.** `/api/health` is not answering. Check the deploy logs.

**Semrush returns an error.** The server passes Semrush's own message through. Code `132` means
your API unit balance is empty, which is a billing matter rather than a bug.

**Asana returns 401.** The token is wrong or revoked. Generate a new one and update the variable.
