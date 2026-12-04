# Windows Deploy Manager: Project Plan

*Draft v1 · 3 December 2026 · For discussion before any code is written*

## 1. Purpose

A self-hosted 'Dokploy for Windows': a small control panel on the Windows PC that deploys and operates apps from Git using Podman, so a new app or a rebuilt host takes minutes of UI work instead of a day of PowerShell, Cloudflare dashboard clicks and copied secrets. The first real workload is Pava OS (api, web, db, caddy, tunnel).

## 2. Design principles

1. **Control plane, not data plane.** Apps run as plain compose projects with restart policies. If the manager is stopped or crashes, the apps keep running.
2. **One execution path.** Every project, whatever its source, becomes a compose project run by Podman. No special cases.
3. **Windows and Podman first.** No Docker Desktop, no WSL tricks the user has to manage by hand.
4. **Offline-first.** The manager, its UI and local access to the apps work with no internet. Only builds, Git polling and the tunnel need it.
5. **Secrets never in plaintext.** Encrypted at rest, masked in the UI, never written to logs.
6. **Every manual step becomes a button or happens automatically.** If it is in MIGRATION.md today, it should be in the UI.
7. **Adopt, don't rebuild.** The running Pava stack is taken over in place, without recreating containers.
8. **Safe by default.** Backup before deploy, health gate after, one-click rollback.

## 3. What it replaces

| Today (manual) | In the manager |
| --- | --- |
| start-pava.ps1 run by a logon task | Windows service that starts the Podman machine and brings every project back at boot |
| update-pava.ps1 (backup, git pull, build, up, prune) | Deploy pipeline with pre-deploy backup, build, health gate, image retention |
| backup-pava.ps1, restore-pava.ps1, install-tasks.ps1, rclone by hand | Backup module: schedules, retention, offsite and restore from the UI |
| local-access.ps1 (certificate trust, portproxy, hosts file) | Local access module, one elevated helper action |
| migrate-from-neon.ps1 | Database import wizard with row-count comparison |
| Cloudflare dashboard: tunnel, token, hostnames, DNS | Cloudflare module using the API |
| .env edited by hand | Encrypted env editor per service |
| podman ps, podman logs | Status, logs and metrics screens |
| MIGRATION.md checklist for making the PC dependable | Host health checks with pass or fail |
| Rebuilding the host from memory | Bootstrap installer plus config export and import |

## 4. Feature catalogue

Legend: **★** = you asked for it. **+** = added by me because our discussion or your repo points to it. **P0 to P5** = the phase it lands in (see section 7). Nothing feasible has been left out; section 9 lists the limits and section 11 what is deliberately not planned.

### A. Projects and services

- **Projects containing services** (app, database, proxy, tunnel, job). Pava OS = api, web, db, caddy, tunnel. ★ P1
- **Per-service and per-project start, stop, restart, status chips.** ★ P1
- **Compose detection:** adding a repo reads the resolved compose config and creates the services; a repo without compose becomes one service. ★ P1
- **Dependency view and start order** (db, then api, then web). + P2
- **Volumes per service** with size and backup flag. + P2
- **Resource limits** (memory, CPU) per service, important on an 8 GB host. + P2
- **View and edit the generated compose file** (advanced). + P2
- **Scheduled jobs:** one-off commands on a cron (reports, cleanup). + P3
- **Run a one-off command or shell in a service** (psql, prisma migrate), behind re-authentication. + P3
- **Duplicate a service or project.** + P3

### B. Source and build

- **Git source:** public and private repos (token or SSH deploy key), branch choice, subfolder or build context for monorepos. ★ P1
- **Build types:** compose file and Dockerfile (path, context, args, target). ★ P1
- **Default templates** for Next.js (standalone output) and NestJS. ★ P2
- **More templates:** Bun or Node generic, static site. + P3
- **Framework detection** from package.json and lockfile, with the matching template proposed, Prisma aware. + P2
- **Build args kept separate from runtime env** (for example NEXT\_PUBLIC\_API\_URL). + P1
- **Watch paths:** in a monorepo, rebuild api only when apps/api changed. + P2
- **Build queue:** one build at a time, memory capped, cancel button, build logs saved per deployment. + P1
- **Pre-deploy and post-deploy commands** (for example prisma migrate deploy). + P2
- **Image retention:** keep the last N images per service for rollback. + P1
- **Offline awareness:** use cached base images, queue deploys that need the network. + P3

### C. Environment and secrets

- **Per-service env editor:** bulk paste a .env, import from .env.example, detect required variables from compose (VAR:? syntax), masked values. ★ P1
- **Needs restart or needs rebuild** hint when a variable changes. + P1
- **Encrypted at rest;** reveal requires re-login; never logged. + P1
- **Project-wide shared variables** and references between services. + P2
- **Generate secrets** (JWT secret, database passwords, VAPID keys). + P2
- **Explicit export to a .env file** for local development. + P3

### D. Deploy pipeline, automatic builds, rollbacks

- **Manual deploy and redeploy.** ★ P1
- **Pipeline:** lock, backup (if a database is linked), fetch, build, pre-deploy command, start, health gate, mark live, cleanup. A failed build never touches the running version. ★ P1
- **Automatic rollback** when the health gate fails. + P1
- **Deployment history:** commit, author, message, duration, status, logs. ★ P1
- **One-click rollback** to any retained deployment without rebuilding, with a warning if a database migration ran since. ★ P1
- **Automatic builds:** poll the branch every few minutes (works behind CGNAT), optional GitHub webhook through the tunnel with signature check. ★ P2
- **Quiet hours:** no automatic deploys during trading hours, for example 08:00 to 18:00. + P2
- **Zero-downtime swap** for stateless services (start new, health check, switch Caddy upstream, stop old). Until then a deploy means a few seconds of restart. + P5

### E. Domains, Cloudflare tunnel, local access

- **Cloudflare connection** with one API token: create and manage the tunnel, run the tunnel container. ★ P2
- **Per-service domains:** ingress rule and DNS record created, updated and removed automatically. ★ P2
- **Domain health check** (resolves, tunnel up, public URL answers). + P2
- **Local HTTPS access** (Caddy internal CA, certificate trust, hosts file, portproxy) with enable, disable and status. ★ P2
- **Protect admin UIs with Cloudflare Access**, including the manager itself. + P3
- **Rate-limit and block rules** (for example login paths, /docs) through the Cloudflare rules API, subject to token scope and free-plan limits. + P3
- **LAN access for other devices with no internet:** router DNS guidance, optional small local DNS helper. + P5

### F. Databases

- **Postgres service template** with version choice, volume, healthcheck and backups on by default. ★ P3
- **Provision database, user and password;** rotate or drop later. ★ P3
- **Link a database to a service** and inject DATABASE\_URL using the internal host. ★ P3
- **Connection strings** (internal, and localhost-only for DBeaver or pgAdmin). ★ P3
- **SQL console,** read-only by default. + P3
- **Import wizard** from another Postgres (Neon) with dump, restore and row-count comparison. + P3
- **Size and connection stats.** + P3
- **Other engines:** Redis, MySQL or MariaDB. + P5
- **Guided major-version upgrade** (dump, new version, restore). + P5

### G. Backups and restore

- **Per-database schedule and retention** (daily, weekly, monthly), local folder. ★ P3
- **Offsite backups configured in the UI** through rclone: S3-compatible stores, Backblaze B2, SFTP and others. Google Drive needs a one-time browser sign-in. ★ P3
- **Encrypt before upload** (rclone crypt). + P3
- **History** with size, duration, status; alerts on failed or missed runs. ★ P3
- **Restore from the UI:** to the same database, to a new database, or to a temporary one for testing. ★ P3
- **Automatic weekly test restore** with a table and row sanity check. + P3
- **Volume backups** (tar) for non-database data. + P3
- **Backup of the manager's own configuration** and encrypted secrets, plus a recovery key. + P2
- **Point-in-time recovery** through WAL archiving. + P5 (optional, complex)

### H. Logs, metrics, health

- **Live logs** per service (follow, search, timestamps, download) and build logs per deployment. ★ P1
- **Container status,** restarts, uptime, health. ★ P1
- **Live resource numbers** (CPU, memory, network, disk I/O) per container. ★ P2
- **Metric history and charts** (1 hour, 24 hours, 7 days). ★ P4
- **Host metrics:** CPU, RAM, free disk on C:, Podman VM disk size, WSL memory limit versus usage. + P4 (disk warnings arrive earlier, P2)
- **Log rotation limits** so logs cannot fill the disk. + P3
- **Uptime checks** per domain from the PC and via an external heartbeat. + P4

### I. Alerts and notifications

- **Channels:** Telegram, email (SMTP), generic webhook, web push to your phone. + P4
- **Rules:** service down or unhealthy, restart loop, deploy failed, backup failed or missed, disk low, VM memory pressure, tunnel down, unexpected reboot, running on battery. + P4
- **External dead-man's-switch:** the PC pings an outside URL on a schedule, so you are told when the whole machine is off. + P4

### J. Host and infrastructure management

- **Boot reconciler:** at startup, start the Podman machine and bring every project marked running back up in order. ★ P1
- **Host health checklist** from MIGRATION.md: service starts without login, sleep and hibernate off, UPS or battery detected, .wslconfig limits, free disk, time sync; BIOS power-on after AC loss as a manual confirmation. + P2
- **Podman machine control:** status, restart, version, update-available notice. + P2
- **Disk cleanup:** prune unused images and build cache, warn on VM disk growth, compaction guidance. + P2
- **Update center:** base images (Postgres minor, Caddy, cloudflared) current versus available, one-click pull and redeploy with a backup first; Podman and WSL versions with instructions; pending Windows reboot detection; maintenance mode. ★ P4
- **Power events:** last boot, unexpected shutdown detected from the Windows event log. + P4

### K. Security and access

- **Admin login** with sessions, lockout and an audit log of every action. + P1
- **UI bound to localhost by default;** LAN or tunnel exposure is opt-in, with Cloudflare Access recommended. + P1
- **TOTP second factor.** + P3
- **Webhook signature verification.** + P2
- **API tokens** for the CLI and automation. + P5
- **Viewer role** for someone who only needs to see status. + P5

### L. Bootstrap, adoption, self-management

- **Adopt a running compose project** (Pava as it runs today) without recreating its containers. + P1
- **Bootstrap installer:** one elevated PowerShell that checks or installs Podman, Git and rclone, registers the service and opens the UI. ★ P2
- **Export and import of the whole configuration** (projects, services, encrypted env, domains, schedules) to rebuild a host. ★ P2
- **Manager self-update** with rollback, version and changelog. + P5
- **CLI companion** (for example: deploy pava-os). + P5

### M. UI and experience

- **Clean Dokploy-style layout:** left navigation (Dashboard, Projects, Databases, Backups, Domains, Monitoring, Host, Settings), project cards, service tabs, dark and light themes. ★ P1
- **Works fully offline;** no CDN assets. + P1
- **Activity feed** of deploys, backups, alerts. + P2
- **Responsive layout usable on a phone,** installable as a PWA. + P4
- **Command palette and global search.** + P5

## 5. Architecture

**Components**

- **Manager service:** one Bun process compiled to a single exe, with a Hono HTTP API, SQLite (bun:sqlite) for state, server-sent events for live logs and status. Runs as a Windows service through a wrapper (WinSW or NSSM).
- **Engine adapter:** thin wrapper around the podman CLI using JSON output (ps, inspect, stats, events, logs). Swappable for the Podman API later.
- **Job runner:** queue for builds, deploys, backups, scheduled jobs; a single build worker.
- **Reconciler:** a loop comparing desired state (what should run) with actual state, used at boot and after failures.
- **Integrations:** git CLI, Cloudflare API, rclone, notifier.
- **Web UI:** React, Vite, Tailwind and shadcn/ui, built to static files embedded in the exe.
- **Elevated helper:** a small script or task, run on demand with a UAC prompt, for admin-only actions (hosts file, certificate trust, portproxy, power settings). The service itself does not run elevated.

**Main data model:** Project, Service, Source, EnvVar (scope, key, encrypted value, build or runtime, secret flag), Deployment (commit, status, image tags, linked backup, log path), Domain, TunnelConfig, Database (role, name, secret reference), BackupJob, BackupRun, RemoteTarget, MetricSample, AlertRule, Notification, AuditEvent, Setting.

**Deploy states:** queued, fetching, building, pre-deploy, starting, health check, then live; or failed, then rolled back.

**Security model**

- Secrets encrypted with AES-256-GCM. The key is protected by Windows DPAPI for the service account, and a recovery key is shown once at setup so a reset Windows profile cannot lock you out.
- UI on 127.0.0.1 by default; remote access only through the tunnel behind Cloudflare Access.
- Every state-changing action goes to the audit log.
- The manager holds every secret, so compromising it compromises everything. This is the main reason for the defaults above.

**Testing approach:** most logic sits behind the engine adapter, so a fake adapter lets bun:test cover pipelines, rollbacks and the reconciler without Podman.

## 6. Screens

1. **Dashboard:** all projects, health summary, recent deploys, host status, alerts.
2. **Projects list and project page:** services as cards with status, domain and last deploy.
3. **Service page, tabs:** General and Source, Environment, Domains, Deployments, Logs, Metrics, Volumes, Advanced (compose view, limits, commands).
4. **Databases:** list, provisioning, users, connection strings, console, import.
5. **Backups:** schedules, history, offsite targets, restore, test restore.
6. **Domains and Cloudflare:** tunnel status, hostnames, local access toggle, rules.
7. **Monitoring:** container and host charts, uptime checks.
8. **Host:** health checklist, Podman machine, disk, update center, power events.
9. **Settings:** users and TOTP, notifications, Git credentials, config export and import, about and update.
10. **Activity and audit.**

## 7. Phases

Sizes are relative: S small, M medium, L large.

| Phase | Size | Contents | Exit criteria |
| --- | --- | --- | --- |
| P0 Spikes | S | Test the risky assumptions (section 8) with throwaway scripts | Every spike passes or the plan is adjusted |
| P1 Core | L | Projects and services, adopt Pava, Git source, compose and Dockerfile builds, env editor, queue, health-gated deploy, rollback, logs, boot reconciler, login, offline UI | Pava is adopted, a new commit deploys with a health gate, a rollback works, the stack returns after a reboot with no manual step |
| P2 Networking and automation | L | Cloudflare module, local access, automatic builds, quiet hours, Next and Nest templates, framework detection, pre-deploy commands, watch paths, shared env and secret generation, resource limits, host checklist, disk cleanup, bootstrap installer, config export and import, activity feed | A second app is added and exposed on a new domain without touching the Cloudflare dashboard; a host can be rebuilt from an export |
| P3 Data | L | Database templates and provisioning, linking, import wizard, SQL console, backups, offsite through rclone, restore, test restore, volume backups, scheduled jobs, one-off shell, TOTP, Access and rate-limit rules | A database is provisioned from the UI; an offsite backup restores into a temporary database automatically |
| P4 Observability and upkeep | M | Metric history and charts, host metrics, alerts and channels, external heartbeat, update center, power events, phone-friendly UI | A forced failure (stop a container, fill the disk warning, pull the power) produces the right alert |
| P5 Polish and extras | M | Zero-downtime swap, extra engines, major-version upgrade, API tokens, viewer role, self-update, CLI, command palette, LAN DNS helper, optional PITR | Chosen case by case |

**Definition of done for v1.0:** two projects running (Pava plus a non-critical app) for two weeks, a power-cut test passed, a restore test passed, and a host rebuilt from the export in under an hour.

## 8. Phase 0 spikes

Each is a throwaway script that answers one question before any real code depends on it.

1. **Boot without login:** can a startup task or service running as your user start the Podman machine and the stack with nobody signed in? This decides whether auto-login stays a requirement.
2. **Compose output:** does the installed compose provider give usable JSON from the resolved config, and what does it do with healthchecks and waiting?
3. **Streaming from Bun:** logs, events and stats from podman child processes on Windows, including clean shutdown.
4. **Podman API reachability** from Bun on Windows (named pipe), to decide whether to stay on the CLI.
5. **Secret protection:** DPAPI through PowerShell or a native call, plus the recovery-key flow.
6. **Build under memory pressure:** a Next build next to the live stack with VM memory caps; measure whether the API is starved.
7. **Cloudflare API:** create a tunnel, ingress rule and DNS record with a scoped token on a test domain.
8. **Adoption:** read the existing Pava compose project by labels and manage it without recreating containers.

## 9. Risks and limits

- **Podman on Windows is a VM tied to a user session.** Spike 1 decides how clean boot can be. A single PC is also a single point of failure; the manager cannot fix hardware, power or ISP problems.
- **Rollback does not undo migrations.** Pava runs Prisma migrations at API start. Every deploy records a backup, and rollback warns when a migration ran since.
- **Builds share a machine with the live stack.** Next builds need around 4 GB. Builds are serialized, memory capped and can be limited to quiet hours.
- **Compose provider differences.** Behavior between compose providers can differ, so the plan keeps to the common subset and tests it in P0.
- **Deploys restart services** for a few seconds until the P5 zero-downtime swap exists.
- **Google Drive offsite needs an interactive sign-in;** S3-compatible stores, B2 and SFTP are simpler.
- **Cloudflare rules** depend on token permissions and free-plan limits.
- **Windows updates and VM disk growth** can only be detected and warned about, not fully controlled.
- **Testing limits:** Windows and Podman specifics need a real Windows machine to verify. Logic can be tested anywhere through the fake adapter.
- **Scope:** this is a long project. The phase exits and the two-week dogfooding rule are the protection against a half-finished tool running production.

## 10. Open decisions

| Decision | Recommendation | Alternative |
| --- | --- | --- |
| Name and repo | Own GitHub repo, name to be chosen | Inside an existing repo |
| Backend | Bun, Hono, SQLite | Elysia, Postgres |
| UI | React, Vite, shadcn/ui, embedded as static files | Next.js (needs a separate server process) |
| Engine access | Podman CLI first | Podman REST API |
| Service wrapper | WinSW or NSSM, picked after spike 1 | Scheduled task only |
| Secrets | AES-GCM, key under DPAPI, recovery key | OS credential store only |
| Builds | On the host, serialized | Build elsewhere, push to a registry |
| Auto deploy | Polling by default, webhook optional | Webhook only |
| Manager UI exposure | Localhost, optional tunnel behind Cloudflare Access | LAN exposure |
| When Pava switches over | After a second project has run two weeks | Immediately |

## 11. Not planned

- Kubernetes, Swarm, multi-node or high availability.
- Buildpacks or Nixpacks (templates and Dockerfiles cover the actual apps).
- Pull-request preview environments.
- Windows containers; Linux or macOS support as a goal (the engine adapter keeps that possible later).
- Built-in mail server, billing, multi-tenant hosting for other people.

## 12. How we could work on it

- **A. Phase by phase in chat.** I write the code and docs, you run them and paste back errors. Good for design and logic; slow for Windows and Podman behavior because I cannot run either from here.
- **B. In the repo with Claude Code on your PC.** It can run Podman, see real errors and fix them in a loop. Best for the integration-heavy phases.
- **C. Hybrid.** Design, data model, UI and the fake-adapter tests here; spikes and integration in Claude Code on the PC.

My suggestion is C, starting with the P0 spikes so the plan is corrected by facts before it is built.
