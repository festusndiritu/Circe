# Decisions and changes from the plan

`PLAN.md` is the original plan. This file records where the first build departs from it and why.
Nothing in the plan was dropped; items were moved, narrowed or deferred.

| # | Change | Why |
| --- | --- | --- |
| 1 | Name is **Reploy**. | User's choice. |
| 2 | **Starts at user logon through a scheduled task, not a Windows service.** WinSW/NSSM are gone from the plan. | Podman's VM belongs to a signed-in user, and the target PC already auto-signs-in. A service would need the user's password stored to reach that VM. The task needs nothing stored, and DPAPI can use the user scope. `reploy doctor` and the **This PC** page warn when auto sign-in is off, because then nothing can start after a power cut. |
| 3 | **Backup before deploy is in P1** as a "run before each deploy" command. | Pava is production and already has `backup-pava.ps1`. Reploy calls it, and a failing backup stops the deploy before anything changes. Native backup schedules, rclone and restore stay in P3. |
| 4 | **Single executable, `reploy.exe`**, built with `bun build --compile`. `reploy install` registers the startup task. | The goal is that someone else can install it in a few steps. The same binary carries the CLI, the server, the UI and the spikes. It cross-compiles from Fedora. |
| 5 | **Engine adapter first, Podman CLI behind it, fake adapter beside it.** Logic is tested against the fake. | Matches the plan's testing approach. `reploy serve --fake` runs the whole UI on any machine with demo data. |
| 6 | **Tailwind v4 and shadcn/ui**, as the plan says. Components are copied into `apps/web/src/components/ui` (add more with `bunx shadcn@latest add <name>` from `apps/web`). | The first build used plain CSS to stay small; the UI outgrew it. Dokploy-level polish needs a component kit. |
| 7 | **Live status by polling `podman ps` every 3 s** and pushing changes over SSE, not by consuming `podman events`. | Simpler and self-healing. Spike 3 reports whether streaming events is reliable enough to switch. |
| 8 | **Rollback = image tags.** Each healthy deploy tags the live image `reploy/<project>-<service>:<deployId>`; the previous one is tagged `prev-<deployId>` first. Automatic and manual rollback both re-point the compose image name and run `up --no-build`. Retention keeps the newest N images. | No rebuild is needed, and nothing depends on registry access. |
| 9 | **Adoption checks `compose config --hash`** against the labels on running containers. | It tells us whether a first `up` would recreate a container, which is the main risk of taking over Pava in place. |
| 10 | Deploy services are a **per-service tick box**, defaulting to services that have a `build:` section. | Pava's `update-pava.ps1` rebuilds `api web` only, not `caddy`. |
| 11 | **Auth is local accounts with Argon2id, HttpOnly SameSite=Strict cookies, lockout, and an Origin check that also accepts `Sec-Fetch-Site: same-origin`, because a proxy or Cloudflare tunnel rewrites `Host`.** TOTP stays P3. | The UI binds to 127.0.0.1 by default. |

## Not done yet (in plan order)

- P1 still to build: env editor and encrypted secrets storage in use (the box exists), Git source for new projects (adoption only for now), build queue across projects, container resource numbers, recovery key.
- Everything in P2 to P5.

## Untested on real hardware

Written against documented behaviour, never run on Windows: DPAPI key store, the scheduled task, `podman` JSON field names on the remote client, `compose config --hash`, named-pipe access. `reploy spike` exists to check each of these.
