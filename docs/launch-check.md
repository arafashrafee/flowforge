# Launch check

A repeatable end-to-end check of the production deployment. CI runs it on
every pull request and push to `master` (job `launch-check`, after `images`);
run it locally before a release too. It uses `docker-compose.prod.yml` exactly as `docs/deploy.md`
describes it (profile `tls`, Caddy in front), drives a real browser through
the main user journey, and rehearses the failures an operator is most likely to
meet.

```bash
ops/launch-check/run.sh
```

It needs Docker with Compose v2.24 or later and `openssl`, and takes about 6
minutes after the images are cached. It creates a throwaway Compose project
(`ff-launch-check-<random>`) with fresh random secrets, binds only ephemeral
loopback ports, and removes its containers, volumes and browser image when it
exits, whether it passes or fails.

## What it checks

Caddy serves `localhost` with its own local CA. The browser (Chromium from
`ops/rehearsal/Dockerfile.browser`, pinned by hash) runs on the stack's edge
network and trusts only that CA, by SPKI pin, so TLS is verified end to end
rather than switched off.

**New user journey** (`ops/launch-check/launch-e2e.mjs`):

0. Check the security headers Caddy adds (HSTS, `X-Frame-Options`,
   `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, COOP) and
   that `Server` and `X-Powered-By` are stripped.
1. Sign up, open the verification link from the email (Mailpit), and land on
   the dashboard with no "confirm your email" banner.
2. Build a workflow in the editor, save it, publish version 1.
3. Run it from the Run workflow dialog and see it reach Completed.
4. Open every dashboard page (`/`, `/workflows/new`, `/workflows`,
   `/executions`, `/analytics`, `/integrations`, `/settings`): each returns 200,
   renders its heading, shows no error state and no demo or fixture content.
5. Clear cookies, sign back in, and find the workflow.

The run fails on any browser console error or uncaught page error.

**Drills**, each followed by the same user signing in, running the workflow
again and seeing the completed count rise:

1. **Full restart:** `down` and `up` with volumes kept.
2. **Redis outage:** a signed-in user queues a run while Redis is stopped. The
   run is accepted and waits as `QUEUED` in PostgreSQL; once Redis returns, the
   worker's reconciler dispatches it and it completes.
3. **Worker crash:** a workflow of Manual Trigger then a 20-second Delay is
   published and run. The worker is killed with SIGKILL while the run waits in
   the delay, the delay ends with no worker running, and a freshly started
   worker must finish the run. (The edge and delay length are set through the
   same draft API the editor uses.)
4. **Backup and restore:** `pg_dump` as in `docs/deploy.md` section 7, `down -v`
   (every volume deleted), restore into a fresh database, `up`. Row counts must
   match and the user must be able to sign in and run the workflow.

## Results, 2026-12-09

All checks pass on `master` plus the fixes below. The manual run behind this
report found:

| Area | Result |
| --- | --- |
| TLS | Caddy issued the `localhost` certificate; the chain verifies against its CA. HTTP redirects to HTTPS (308). A request for an unknown host gets an empty response from Caddy and never reaches the web server; the web server rejects a foreign `Host` with 400. |
| Health | `/api/health` 200; `/api/ready` reports `database` and `redis` and returns 503 while Redis is down. |
| User journey | 15/15 steps, no console errors. |
| Restart | All services healthy again in about 17 s; sessions and data intact. |
| Redis outage | Sign-in fails closed with "Authentication is temporarily unavailable. Please try again." A user already signed in can still queue a run; it completed 4 s after Redis came back. |
| Backup/restore | 75 KB dump; restore without errors; users, workflows, executions and versions identical; `migrate` re-applied the runtime grants; the `maintenance` service ran a retention pass. |
| Retention | `maintenance` healthy after every drill. |

### Fixed during the check

- **Sample workflows on a real dashboard.** A new workspace showed
  "Workflows 0" next to three fixture workflows, one in a "Paused" state
  FlowForge does not have. The overview now lists the workspace's five most
  recently updated workflows with Published or Draft, or a link to create the
  first one.
- **Hydration error on `/analytics`** (React #418). Each chart bar's SVG
  `<title>` had several child nodes, which React 19 renders empty on the
  server but filled on the client. It is now one string; a unit test checks
  the server markup.
- **Out-of-date text.** The new-workflow page said saving and publishing were
  not available yet; the footer called the app an "interactive preview" with
  "demo" sections; the Settings shortcut said settings were coming later.
- **Top bar.** The workspace name appeared twice (a label and the switcher)
  and the role badge wrapped under the switcher. The label is gone and the
  badge sits beside the switcher.

### Notes for operators

- Back up Caddy's data volume too if you want to keep the same certificates
  across a rebuild. Otherwise Caddy requests new ones on start, which counts
  against Let's Encrypt rate limits if it happens often.
- Repeated sign-ups from one address hit the sign-up rate limit ("Too many
  signups from this network. Please try again later."). This is intended; the
  check clears the rate-limit keys between its own runs.
- The worker-crash drill kills the worker during a delay, when the run's
  state is already in PostgreSQL. A crash in the middle of an HTTP request is
  covered by the lease-expiry integration tests (`durable-http-attempt`).
