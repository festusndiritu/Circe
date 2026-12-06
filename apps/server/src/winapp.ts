/**
 * The app window: Circe's own UI in a chromeless Edge (or Chrome) window with a dedicated profile, so it looks
 * and behaves like an app, not like a browser tab. Windows only; elsewhere callers fall back to the browser.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { run, type RunResult } from "@circe/core";

type Env = Record<string, string | undefined>;

/** Installed Chromium browsers that support --app, best first. */
export function browserCandidates(env: Env): string[] {
  const pf = env.ProgramFiles ?? "C:\\Program Files";
  const pf86 = env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
  const local = env.LOCALAPPDATA ?? "";
  return [
    join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
    join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
    join(pf, "Google", "Chrome", "Application", "chrome.exe"),
    join(pf86, "Google", "Chrome", "Application", "chrome.exe"),
    ...(local ? [join(local, "Google", "Chrome", "Application", "chrome.exe")] : []),
  ].map((p) => p.replace(/\//g, "\\"));
}

export function findBrowser(env: Env, exists: (p: string) => boolean = existsSync): string | undefined {
  return browserCandidates(env).find(exists);
}

/** Command-line flags that make the browser show `url` as an app window with its own profile. */
export function appWindowArgs(url: string, profileDir: string): string[] {
  return [`--app=${url}`, `--user-data-dir=${profileDir}`, "--no-first-run", "--no-default-browser-check", "--window-size=1320,880"];
}

const FOCUS_SCRIPT = `Add-Type 'using System;using System.Runtime.InteropServices;public class CirceWin{[DllImport("user32.dll")]public static extern bool ShowWindowAsync(IntPtr h,int c);[DllImport("user32.dll")]public static extern bool SetForegroundWindow(IntPtr h);}'
$p = Get-Process msedge,chrome -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like 'Circe*' } | Select-Object -First 1
if ($p) { [void][CirceWin]::ShowWindowAsync($p.MainWindowHandle, 9); [void][CirceWin]::SetForegroundWindow($p.MainWindowHandle); 'focused' } else { 'none' }`;

export type OpenResult = "focused" | "launched" | "default-browser" | "unsupported";

export interface OpenDeps {
  platform?: string;
  env?: Env;
  exists?: (p: string) => boolean;
  run?: (cmd: string, args: string[], o?: { timeoutMs?: number }) => Promise<RunResult>;
  spawn?: (cmd: string[]) => void;
}

/**
 * Show the app window. Without a `hash` an already open window is brought to the front; with one (for example
 * #/setup) a window is opened at that page.
 */
export async function openAppWindow(url: string, dataDir: string, hash?: string, deps: OpenDeps = {}): Promise<OpenResult> {
  const platform = deps.platform ?? process.platform;
  if (platform !== "win32") return "unsupported";
  const runCmd = deps.run ?? run;
  // The browser window must be allowed to show; the cmd.exe that hands a link to the default browser must not.
  const spawn = deps.spawn ?? ((cmd: string[]) => void Bun.spawn(cmd, { stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: cmd[0] === "cmd.exe" }));

  if (!hash) {
    const r = await runCmd("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", FOCUS_SCRIPT], { timeoutMs: 15_000 }).catch(() => null);
    if (r?.stdout.includes("focused")) return "focused";
  }
  const target = url + (hash ?? "");
  const browser = findBrowser(deps.env ?? process.env, deps.exists);
  if (browser) {
    spawn([browser, ...appWindowArgs(target, join(dataDir, "webview"))]);
    return "launched";
  }
  // No Chromium browser: let Windows pick the default one.
  spawn(["cmd.exe", "/c", "start", "", target]);
  return "default-browser";
}
