# Reploy

Deploy and run your apps from Git on a Windows PC, using Podman. A small control panel, one `reploy.exe`,
no Docker Desktop. Apps keep running if Reploy stops: it is a control plane, not part of your apps.

**Status: 0.2.** It can adopt a running compose project, start/stop/restart it, show logs and live usage,
deploy with a pre-deploy backup hook, a health gate and automatic rollback, roll back on demand, bring
a project back after a reboot, store encrypted environment variables, publish domains through a
Cloudflare tunnel, and run scheduled PostgreSQL backups with restore. See `docs/PLAN.md` for the whole plan and `docs/DECISIONS.md` for what changed.

## Develop on Linux (Fedora)

```bash
bun install
bun test                  # 36 tests, no Podman needed
bun run dev --fake        # server on :7420 with a pretend Pava stack
bun run dev:web           # in a second terminal: UI with hot reload on :5173
bun run typecheck
```

Open http://127.0.0.1:5173 (or :7420 once built). First visit asks you to create the admin account.
With real Podman installed, drop `--fake` and run `bun run doctor` and `bun run apps/server/src/cli.ts discover`.

## Build the Windows exe on Linux

```bash
bun run build:win         # dist/reploy.exe, about 110 MB, UI embedded
```

## Install on the Windows PC

1. Copy `reploy.exe` somewhere permanent, for example `C:\Reploy\`.
2. `reploy.exe doctor` shows what is missing (Podman, compose, Git, auto sign-in).
3. `reploy.exe install` registers a task that starts Reploy when you sign in.
4. `reploy.exe serve`, then open http://127.0.0.1:7420 and create the admin account.
5. **Adopt a running project** and press Deploy when you have new commits.

Reploy listens on this PC only by default. To reach it from elsewhere, put it behind a Cloudflare tunnel
with Cloudflare Access; do not open the port on your router.

## Check this PC before building more: phase 0 spikes

`spikes/README.md`. Two read-only steps, then paste the output into the chat.

## Layout

```
packages/core     engine adapter (Podman CLI + fake), adoption, deploy pipeline, reconciler, secrets, host checks
apps/server       Hono API, SQLite store, auth, deploy runner, CLI (`reploy`), spike runner
apps/web          React UI, built to static files and embedded in the exe
scripts/          build.ts (exe), apply-patches.sh (patch workflow)
spikes/           P0 scripts for the real PC
docs/             PLAN, DECISIONS, WORKFLOW
```

## Working by patches

`docs/WORKFLOW.md`. Short version: `scripts/apply-patches.sh <zip>`, then `bun install && bun test`.

## Security notes

- Passwords: Argon2id. Sessions: random token, only its hash is stored, HttpOnly, SameSite=Strict, 12 hours.
- Five wrong passwords lock the account for five minutes. Writes with a foreign `Origin` are refused.
- Secrets box is AES-256-GCM. The key is DPAPI-protected on Windows. On Linux it is a 0600 file (dev only).
- The "run before each deploy" command runs with your user's rights. Only an admin can set it.
