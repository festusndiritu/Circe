import { homedir } from "node:os";
import { join } from "node:path";
import { LEGACY, preferExisting } from "./legacy.ts";
import { run } from "./proc.ts";
import { DpapiKeyStore, FileKeyStore, type KeyStore } from "./secrets.ts";

export type Tri = "yes" | "no" | "unknown";

/** Everything that differs between operating systems lives behind this interface. */
export interface Platform {
  readonly os: "windows" | "linux" | "darwin";
  dataDir(): string;
  keyStore(dataDir: string): KeyStore;
  /** Start the container engine if it needs starting (Podman machine on Windows/macOS). */
  ensureEngine(): Promise<void>;
  /** Is Windows set to sign in automatically? (Podman's VM belongs to a signed-in user.) */
  autologon(): Promise<Tri>;
  /** Start Circe automatically when the user signs in. Returns a human-readable result. */
  registerAutostart(exe: string, args: string[]): Promise<string>;
  unregisterAutostart(): Promise<string>;
  /** Is the startup task registered? */
  autostartRegistered(): Promise<boolean>;
}

/**
 * The exe the startup task should launch. `circe install` may be run from circe-cli.exe (console); the task must
 * start its sibling circe.exe (GUI, no console window) so nothing flashes at sign-in.
 */
export function guiExeFor(exe: string): string {
  const m = /^(.*[\\/])?circe-cli(\.exe)?$/i.exec(exe);
  return m ? `${m[1] ?? ""}circe${m[2] ?? ""}` : exe;
}

class WindowsPlatform implements Platform {
  readonly os = "windows" as const;
  dataDir() {
    return preferExisting(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "Circe", LEGACY.name);
  }
  keyStore(dir: string) {
    return new DpapiKeyStore(join(dir, "master.key.dpapi"));
  }
  async ensureEngine() {
    await run("podman", ["machine", "start"], { timeoutMs: 180_000 });
  }
  async autologon(): Promise<Tri> {
    const r = await run("reg", ["query", "HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon", "/v", "AutoAdminLogon"]);
    if (r.code !== 0) return "unknown";
    return /AutoAdminLogon\s+REG_SZ\s+1/i.test(r.stdout) ? "yes" : "no";
  }
  async registerAutostart(exe: string, args: string[]) {
    const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
    const gui = /[\\/]circe\.exe$/i.test(exe);
    const script = [
      `$me = "$env:USERDOMAIN\\$env:USERNAME"`,
      // The GUI exe has no console window, so it can be launched directly. A console exe would flash a window at
      // logon, so that one is launched through a hidden PowerShell.
      gui
        ? `$a = New-ScheduledTaskAction -Execute ${q(exe)} -Argument ${q(args.join(" "))}`
        : `$a = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ${q(`-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command "& '${exe.replace(/'/g, "''")}' ${args.join(" ")}"`)}`,
      `$t = New-ScheduledTaskTrigger -AtLogOn -User $me`,
      `$s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1)`,
      `$p = New-ScheduledTaskPrincipal -UserId $me -LogonType Interactive -RunLevel Limited`,
      `Register-ScheduledTask -TaskName 'Circe' -Action $a -Trigger $t -Settings $s -Principal $p -Force | Out-Null`,
      // Drop the task from before the rename, so two copies never race for the port at sign-in.
      `Unregister-ScheduledTask -TaskName '${LEGACY.name}' -Confirm:$false -ErrorAction SilentlyContinue`,
      `Write-Output 'registered'`,
    ].join("; ");
    const r = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], { timeoutMs: 60_000 });
    if (r.code !== 0) throw new Error(`could not register the Circe startup task: ${r.stderr.trim() || r.stdout.trim()}`);
    return "Scheduled task 'Circe' will start Circe whenever you sign in.";
  }
  async autostartRegistered() {
    const r = await run("schtasks", ["/query", "/tn", "Circe"], { timeoutMs: 15_000 });
    return r.code === 0;
  }
  async unregisterAutostart() {
    let removed = false;
    for (const task of ["Circe", LEGACY.name]) {
      const r = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `Unregister-ScheduledTask -TaskName '${task}' -Confirm:$false`]);
      removed ||= r.code === 0;
    }
    return removed ? "Startup task removed." : "No startup task to remove.";
  }
}

class UnixPlatform implements Platform {
  constructor(readonly os: "linux" | "darwin") {}
  dataDir() {
    const base = process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share");
    return preferExisting(base, "circe", LEGACY.slug);
  }
  keyStore(dir: string) {
    return new FileKeyStore(join(dir, "master.key"));
  }
  async ensureEngine() {
    if (this.os === "darwin") await run("podman", ["machine", "start"], { timeoutMs: 180_000 });
  }
  async autologon(): Promise<Tri> {
    return "unknown";
  }
  async registerAutostart(): Promise<string> {
    return "Autostart on Linux/macOS is not implemented yet. Run `circe serve` from a systemd user unit.";
  }
  async unregisterAutostart(): Promise<string> {
    return "Nothing to remove.";
  }
  async autostartRegistered() {
    return false;
  }
}

export function detectPlatform(): Platform {
  if (process.platform === "win32") return new WindowsPlatform();
  return new UnixPlatform(process.platform === "darwin" ? "darwin" : "linux");
}
