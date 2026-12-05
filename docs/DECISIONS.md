# Decisions and changes from the plan

`PLAN.md` is the original plan. This file records where the first build departs from it and why.
Nothing in the plan was dropped; items were moved, narrowed or deferred.

| # | Change | Why |
| --- | --- | --- |
| 1 | Name is **Circe** (first built as Reploy). | An app called Reploy already exists. Installs made under the old name keep their data folder, database and rollback images; `circe install` replaces the old startup task. See `packages/core/src/legacy.ts`. |
| 2 | **Starts at user logon through a scheduled task, not a Windows service.** WinSW/NSSM are gone from the plan. | Podman's VM belongs to a signed-in user, and the target PC already auto-signs-in. A service would need the user's password stored to reach that VM. The task needs nothing stored, and DPAPI can use the user scope. `circe doctor` and the **This PC** page warn when auto sign-in is off, because then nothing can start after a power cut. |
| 3 | **Backup before deploy is in P1** as a "run before each deploy" command. | Pava is production and already has `backup-pava.ps1`. Circe calls it, and a failing backup stops the deploy before anything changes. Native backup schedules, rclone and restore stay in P3. |
| 4 | **Single executable, `circe.exe`**, built with `bun build --compile`. `circe install` registers the startup task. | The goal is that someone else can install it in a few steps. The same binary carries the CLI, the server, the UI and the spikes. It cross-compiles from Fedora. |
| 5 | **Engine adapter first, Podman CLI behind it, fake adapter beside it.** Logic is tested against the fake. | Matches the plan's testing approach. `circe serve --fake` runs the whole UI on any machine with demo data. |
| 6 | **Tailwind v4 and shadcn/ui**, as the plan says. Components are copied into `apps/web/src/components/ui` (add more with `bunx shadcn@latest add <name>` from `apps/web`). | The first build used plain CSS to stay small; the UI outgrew it. Dokploy-level polish needs a component kit. |
| 7 | **Live status by polling `podman ps` every 3 s** and pushing changes over SSE, not by consuming `podman events`. | Simpler and self-healing. Spike 3 reports whether streaming events is reliable enough to switch. |
| 8 | **Rollback = image tags.** Each healthy deploy tags the live image `circe/<project>-<service>:<deployId>`; the previous one is tagged `prev-<deployId>` first. Automatic and manual rollback both re-point the compose image name and run `up --no-build`. Retention keeps the newest N images. | No rebuild is needed, and nothing depends on registry access. |
| 9 | **Adoption checks `compose config --hash`** against the labels on running containers. | It tells us whether a first `up` would recreate a container, which is the main risk of taking over Pava in place. |
| 10 | Deploy services are a **per-service tick box**, defaulting to services that have a `build:` section. | Pava's `update-pava.ps1` rebuilds `api web` only, not `caddy`. |
| 11 | **Auth is local accounts with Argon2id, HttpOnly SameSite=Strict cookies, lockout, and an Origin check that also accepts `Sec-Fetch-Site: same-origin`, because a proxy or Cloudflare tunnel rewrites `Host`.** TOTP stays P3. | The UI binds to 127.0.0.1 by default. |

| 12 | **Stored variables reach compose through a generated override file that holds only `${CIRCE_...}` references.** Values travel in the compose process environment. | Nothing secret is written to disk in plaintext. Running `compose` by hand will not see them. |
| 13 | **Domains use an existing, dashboard-managed Cloudflare tunnel.** Circe refuses to take over a route or DNS record pointing elsewhere. | Pava's live hostnames must not be overwritten. Creating the tunnel itself is still to do. |
| 14 | **Backups are `pg_dump -Fc` files, kept N per schedule, with an optional `rclone copyto`.** Replace-restore takes a safety backup first. | Offsite retention, encryption and remote setup in the UI are still to do. |
| 15 | **One deploy builds at a time per machine; the rest wait in a visible queue.** Kill Build stops the running build (process tree), Cancel Queues drops the waiting ones. Rollbacks skip the queue. Once containers are being replaced, cancel is refused. | Concurrency is a constant (1); no per-project limit setting yet. |
| 16 | **Dialogs are gone. Forms and confirmations open in the screen area (panels), and every form guards unsaved edits.** Leaving asks in the page, not in a pop-up. | Confirms on small actions are non-modal popovers next to the button. |
| 17 | **GitHub: device flow with your own OAuth App client ID, or a pasted token.** The token is sealed in the database and handed to git through environment variables, never written into a URL or the repo's config. | You register the OAuth App once. Scope is `repo` (GitHub offers nothing narrower for private repos with device flow). |
| 18 | **Auto deploy polls `git ls-remote` every 2 minutes instead of using webhooks.** Nothing needs to be exposed to the internet. Optional quiet hours. | A push can take up to 2 minutes to be noticed. |
| 19 | **Previews build only branches of the same repository, never forks**, and copy the service's variables. | A fork's code would run with your secrets. Each preview is a full copy, so the limit defaults to 3. |
| 20 | **Schedules, volume backups and patches run through the engine** (`exec`, `volume export/import`, a file write into the fresh checkout). Schedules are skipped, not replayed, when the PC was off. | Volume restore overwrites same-named files and does not delete newer ones. |
| 21 | **Windows: Setup.exe installs `circe.exe` (app, tray, own window) and `circe-cli.exe` (console).** Per-user install. The blank-PC setup is a page in the app, not a separate tool. | Untested on hardware. See `docs/WINDOWS.md`. |

## Plan coverage (section 4 of PLAN.md)

| Area | Built | Still to do |
| --- | --- | --- |
| A Projects | Adopt, services, start/stop/restart, bulk actions | New project from compose, dependency view, volumes, limits, compose editor, scheduled jobs, shell, duplicate |
| B Source and build | git pull, deploy, deploy one service, rollback, retention | Templates, detection, build args beyond env |
| C Environment | Per-service editor, bulk paste, runtime/build scope, encrypted, reveal with password, needs-apply hint | .env.example import, required-variable detection, shared variables, generator, export |
| E Domains | Cloudflare API connection, per-service routes and DNS, URL check | Creating the tunnel, local HTTPS access, Access and rate-limit rules |
| F Databases | List, link to backups | Templates, provisioning, linking, connection strings, console, import, stats |
| G Backups | Schedules, retention, history, run now, restore (new or replace), rclone copy | Remote setup in UI, crypt, test restore, alerts, volume backups, config backup, recovery key |
| H Monitoring | Logs with search and download, live CPU, memory, network, disk | History charts, host metrics, log rotation, uptime checks |
| I Alerts | - | All |
| J Host | Boot reconciler, health checks | Machine control, cleanup, update center, power events |
| K Security | Login, lockout, audit log screen, password change | TOTP, API tokens, viewer role, webhooks |
| L Bootstrap | Adoption, Setup.exe, blank-PC setup page, tray, app window | Export/import, self-update, code signing, CLI deploy |
| M UI | Sidebar layout, account card, themes, filters, breadcrumbs | Dashboard page, PWA, command palette |

## Untested on real hardware

Written against documented behaviour, never run on Windows (also everything in `docs/WINDOWS.md`, the Setup steps, tray, app window and installer; and `podman volume export/import`, `exec`, `ls-remote` and `taskkill /T /F` from this round): DPAPI key store, the scheduled task, `podman` JSON field names on the remote client, `compose config --hash`, named-pipe access. `circe spike` exists to check each of these.

Also unverified: `podman stats` field names, `podman cp` and `pg_dump` through the remote client, variable
pass-through to the compose provider, and the Cloudflare calls against a real account.
