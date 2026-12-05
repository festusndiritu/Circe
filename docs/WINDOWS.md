# Circe on Windows

## What you get

`Circe-Setup-<version>.exe` installs two programs under `%LOCALAPPDATA%\Programs\Circe` (no administrator prompt):

| File | What it is |
| --- | --- |
| `circe.exe` | The app. Double-click: starts the server if it is not running, puts an icon in the tray, opens Circe in its own window (Edge or Chrome in app mode, with its own profile). Opening it again brings the window forward. No console window. |
| `circe-cli.exe` | The same program with a console, for `doctor`, `serve`, `quit`, `install`, `uninstall`, `discover`, `spike` and for reading logs live. |

The tray icon menu: Open Circe, Check this PC, Start with Windows, Quit Circe. Quitting stops the control panel only. Your apps keep running.

Start with Windows runs `circe.exe --background` at sign-in: tray icon and server, no window. Windows must sign in by itself for this to work after a power cut: that is the "Sign in automatically" step below.

## Setting up a blank Windows PC

Open Circe, then **Set up this PC** (left menu, or tray icon, Check this PC). Steps run top to bottom and each shows what it does and its output.

1. **Virtualization is on.** Check only. If it is off, it is a BIOS/UEFI switch Circe cannot flip.
2. **Windows Subsystem for Linux.** `wsl --install --no-distribution`. Asks permission (UAC) and needs a restart.
3. **Git for Windows.** Downloaded from the latest GitHub release and installed silently. Asks permission.
4. **Podman.** Latest release installer from GitHub. Asks permission.
5. **Compose provider.** `docker-compose.exe` from the Docker releases (the CLI only, not Docker Desktop), placed where Podman finds it.
6. **Memory limit for the Podman VM.** Writes `%USERPROFILE%\.wslconfig` from a value you choose (default: half the RAM, 2 to 12 GB).
7. **Podman machine.** `podman machine init` and `start`.
8. **Never sleep on power.** `powercfg` standby timeout to 0 for AC.
9. **Sign in automatically (optional but needed for a server).** Downloads Microsoft's Sysinternals Autologon and asks for your Windows password. It is stored by Windows (LSA secret), not by Circe.
10. **Start Circe with Windows.** Registers the sign-in task.

If a restart is needed, Circe says so, and after the restart opens by itself on this page and carries on from where it stopped (as long as Start with Windows is on, which the installer's last page offers).

## Building the installer (on Fedora)

```bash
sudo dnf install mingw32-nsis      # makensis
bun run build:installer            # dist/Circe-Setup-0.2.0.exe, about 80 MB
```

`bun run build:win` alone makes `dist/circe.exe` and `dist/circe-cli.exe`. The GUI exe is the console exe with the Windows "GUI subsystem" flag set in its header (two bytes); nothing else differs.

## NOT TESTED ON WINDOWS HARDWARE

Everything below compiles, is unit-tested with fakes, and the installer builds. None of it has been run on Windows, because it was written on Linux. Please run this checklist once and send me what fails.

- [ ] Installer runs with no admin prompt; Start menu and desktop shortcuts appear; uninstall removes them and leaves `%LOCALAPPDATA%\Circe` alone.
- [ ] `circe.exe` double-click: no console flashes; a tray icon appears; the app window opens (Edge). Window title starts with "Circe".
- [ ] Double-click `circe.exe` again: the existing window comes forward, no second server ("port in use" in the log would mean it did not work).
- [ ] Tray menu: Open, Check this PC, Start with Windows toggles the Task Scheduler task `Circe`, Quit closes the tray icon and the server; `podman ps` still lists your apps.
- [ ] A GUI-subsystem Bun exe has no stdout. Look for `%LOCALAPPDATA%\Circe\circe.log` after launch. If the exe dies silently at start, run `circe-cli.exe serve` and send me the output.
- [ ] Set up this PC, on a spare/blank PC or VM with nested virtualization: each step, especially the UAC prompts (output reaches the page via a log file the elevated script writes), the restart-and-resume, and `podman machine init`.
- [ ] Windows SmartScreen will warn about an unsigned installer. That is expected until it is code-signed.
- [ ] Edge/Chrome `--app` window: the dedicated profile lives in `%LOCALAPPDATA%\Circe\webview`.
- [ ] Preview deployments, volume backups (`podman volume export/import`), schedules (`podman exec ... sh -c`), patches and the GitHub deploy against the real Podman machine.
- [ ] Killing a build mid-way: `taskkill /T /F` ends `podman build` and its children, and no half-built image is left in use.

Known limits: the tray icon is a PowerShell NotifyIcon (~40 MB, one extra hidden process); the installer is per-user, so Circe cannot start before anyone signs in (Windows has to sign in for rootless Podman anyway); no code signing; no auto-update yet.
