# Phase 0 spikes

Goal: learn how this PC and its Podman actually behave before the real code depends on a guess.
Everything here is **read-only**. Nothing is started, stopped, built, pulled or removed.

## Step 1: no tools needed (2 minutes)

On the PC, in PowerShell (a normal one, not admin):

```powershell
cd <folder with collect.ps1>
powershell -ExecutionPolicy Bypass -File .\collect.ps1 -ProjectDir C:\pava-hardware
```

It writes `reploy-collect.txt`. Paste the contents into the chat. It holds versions, container names and
compose labels, and whether Autologon and the startup task are set. It does **not** read `.env` or container
environment variables.

## Step 2: the real binary (5 minutes)

On Fedora, from the repo root: `bun run build:win`, then copy `dist/reploy.exe` to the PC. On the PC:

```powershell
.\reploy.exe spike --project pava --workdir C:\pava-hardware
```

It writes `reploy-spike-report.txt` and prints the same. Paste that too. What each section answers:

| Section | Question |
| --- | --- |
| Spike 8 | Can Reploy take over the running Pava stack without recreating containers? Does compose's config hash match what the containers were created with? |
| Spike 2 | Does your compose provider print usable JSON? |
| Spike 3 | Do logs, events and stats stream from Bun on Windows, and does aborting leave a stray `podman.exe` behind? |
| Spike 4 | Can Bun talk to the Podman API pipe? (Only matters if the CLI turns out too slow.) |
| Spike 5 | Does DPAPI protect the secrets key (round trip, key not stored in the clear)? |
| Spike 1 | Is auto sign-in on, and which startup tasks exist? |

## Step 3: by hand, only when asked (spike 6)

Build pressure. While the shop is quiet, run `podman stats` in one window and `podman compose build web`
in another, and note peak memory and whether `pava-api` stays healthy. Report the numbers.

## Not here

Spike 7 (Cloudflare API) waits for phase 2.
