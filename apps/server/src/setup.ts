/**
 * Blank-PC setup: the steps that take a fresh Windows 10/11 machine to "can host apps".
 *
 * Every step is idempotent: `detect` says what is already true, `run` only does what is missing. All processes go
 * through an injectable runner, so the planning logic is tested on any OS; what the scripts do on a real Windows
 * PC is listed as untested in docs/WINDOWS.md.
 *
 * Circe itself never runs elevated. A step that needs administrator rights writes a PowerShell script and starts
 * it with `Start-Process -Verb RunAs` (a UAC prompt). The script logs to a file, which Circe tails and shows.
 */
import type { Context, Hono } from "hono";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import { basename, dirname, join } from "node:path";
import { guiExeFor, run, type Platform, type RunResult } from "@circe/core";
import type { Ctx } from "./context.ts";

export type StepStatus = "done" | "todo" | "blocked" | "needs-reboot";

export interface Detect {
  status: StepStatus;
  detail: string;
}

export type Runner = (cmd: string, args: string[], o?: { timeoutMs?: number; onLine?: (line: string) => void }) => Promise<RunResult>;

export interface SetupEnv {
  os: Platform["os"];
  run: Runner;
  dataDir: string;
  home: string;
  localAppData: string;
  appData: string;
  totalMemBytes: number;
  cpus: number;
  exe: string;
  platform: Pick<Platform, "autologon" | "registerAutostart">;
  settings: { get(key: string): string | null; set(key: string, value: string): void };
  exists(path: string): boolean;
  readText(path: string): Promise<string | null>;
  writeText(path: string, text: string): Promise<void>;
  sleep(ms: number): Promise<void>;
}

export interface StepOutcome {
  needsReboot?: boolean;
  message?: string;
}

export interface StepParam {
  key: string;
  label: string;
  hint?: string;
  options: { value: string; label: string }[];
  value: string;
}

export interface StepDef {
  id: string;
  title: string;
  /** One sentence for a person who has never set up a server. */
  why: string;
  /** Needs a UAC prompt. */
  elevated: boolean;
  /** Not needed to host, only recommended. */
  optional?: boolean;
  /** Label for the button. Steps without `run` are checks only. */
  action?: string;
  /** Steps that must be done first. */
  needs?: string[];
  /** Shown while the step is not done, for things Circe cannot do for you. */
  manual?: string;
  detect(env: SetupEnv): Promise<Detect>;
  params?(env: SetupEnv): StepParam[];
  run?(env: SetupEnv, log: (line: string) => void, params: Record<string, string>): Promise<StepOutcome>;
}

/* ---------------------------------------------------------------------------------------------------------- */
/* PowerShell plumbing                                                                                         */
/* ---------------------------------------------------------------------------------------------------------- */

/** Single-quote a string for PowerShell. */
export const psq = (s: string) => `'${s.replace(/'/g, "''")}'`;

const HELPERS = `
$ProgressPreference = 'SilentlyContinue'
$ErrorActionPreference = 'Stop'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch {}
function Exec([string]$File, [string[]]$ArgList) {
  # Windows PowerShell 5.1 turns any stderr line of a native program into an error under 'Stop'.
  $saved = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $global:LASTEXITCODE = 0
  & $File @ArgList 2>&1 | ForEach-Object { Say ("" + $_) }
  $exit = $LASTEXITCODE
  $ErrorActionPreference = $saved
  if ($exit -ne 0) { throw "$File exited with code $exit" }
}
function Download([string]$Url, [string]$To) {
  Say "Downloading $Url"
  Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $To -Headers @{ 'User-Agent' = 'Circe' }
}
function GitHubAsset([string]$Repo, [string]$Pattern) {
  $r = Invoke-RestMethod -UseBasicParsing -Uri "https://api.github.com/repos/$Repo/releases/latest" -Headers @{ 'User-Agent' = 'Circe' }
  $a = $r.assets | Where-Object { $_.name -match $Pattern } | Select-Object -First 1
  if (-not $a) { throw "No release file matching $Pattern in $Repo" }
  return $a.browser_download_url
}
function HasWinget { return [bool](Get-Command winget -ErrorAction SilentlyContinue) }
`;

/** Wrap a step body into a complete script. With `logFile` it logs to that file and writes `<logFile>.code`. */
export function wrapScript(body: string, logFile?: string): string {
  const say = logFile
    ? `function Say([string]$m) { Add-Content -LiteralPath ${psq(logFile)} -Value $m -Encoding UTF8 }`
    : `function Say([string]$m) { Write-Output $m }`;
  const tail = logFile ? `Set-Content -LiteralPath ${psq(logFile + ".code")} -Value $code` : "";
  return `${say}\n${HELPERS}\n$code = 0\ntry {\n& {\n${body}\n}\n} catch {\n  Say ("ERROR: " + $_.Exception.Message)\n  $code = 1\n}\n${tail}\nexit $code\n`;
}

const PS_ARGS = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass"];

/** Run a PowerShell body as the signed-in user, streaming its output. */
export async function runScript(env: SetupEnv, body: string, log: (l: string) => void): Promise<number> {
  const dir = join(env.dataDir, "setup");
  const file = join(dir, `step-${Date.now().toString(36)}.ps1`);
  await env.writeText(file, "﻿" + wrapScript(body));
  try {
    const r = await env.run("powershell.exe", [...PS_ARGS, "-File", file], { timeoutMs: 60 * 60_000, onLine: log });
    return r.code;
  } finally {
    await rm(file, { force: true }).catch(() => {});
  }
}

/**
 * Run a PowerShell body elevated: one UAC prompt, then the script runs hidden and logs to a file that is tailed
 * here. Returns the script's exit code, or -1 if it never started (the prompt was declined).
 */
export async function runElevated(env: SetupEnv, body: string, log: (l: string) => void): Promise<number> {
  const dir = join(env.dataDir, "setup");
  const stamp = Date.now().toString(36);
  const file = join(dir, `admin-${stamp}.ps1`);
  const logFile = join(dir, `admin-${stamp}.log`);
  await env.writeText(file, "﻿" + wrapScript(body, logFile));
  await env.writeText(logFile, "");

  let offset = 0;
  let pending = "";
  const pump = async () => {
    const text = await env.readText(logFile);
    if (text === null || text.length <= offset) return;
    pending += text.slice(offset).replace(/^﻿/, "");
    offset = text.length;
    const parts = pending.split(/\r?\n/);
    pending = parts.pop() ?? "";
    for (const p of parts) if (p.trim()) log(p);
  };

  const launch = `Start-Process -FilePath powershell.exe -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File',${psq(file)}`;
  log("Windows will ask for permission. Choose Yes to continue.");
  const timer = setInterval(() => void pump().catch(() => {}), 500);
  try {
    const r = await env.run("powershell.exe", [...PS_ARGS, "-Command", launch], { timeoutMs: 60 * 60_000 });
    await pump();
    if (pending.trim()) log(pending.trim());
    const code = await env.readText(logFile + ".code");
    if (code === null) {
      log(r.stderr.trim() ? r.stderr.trim().split("\n").pop()! : "The administrator prompt was declined, or the step did not start.");
      return -1;
    }
    return Number(code.trim()) || 0;
  } finally {
    clearInterval(timer);
    await Promise.all([rm(file, { force: true }), rm(logFile, { force: true }), rm(logFile + ".code", { force: true })]).catch(() => {});
  }
}

const clean = (s: string) => s.replace(/\0/g, "").trim();

/* ---------------------------------------------------------------------------------------------------------- */
/* Pure helpers (tested)                                                                                       */
/* ---------------------------------------------------------------------------------------------------------- */

/** Set keys in the [wsl2] section of .wslconfig, keeping everything else (and other keys in the section). */
export function upsertWslConfig(text: string, values: Record<string, string>): string {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^\s*\[wsl2\]\s*$/i.test(l));
  if (start < 0) {
    const head = text.trim() ? text.replace(/\s*$/, "\n\n") : "";
    return `${head}[wsl2]\n${Object.entries(values).map(([k, v]) => `${k}=${v}`).join("\n")}\n`;
  }
  let end = lines.findIndex((l, i) => i > start && /^\s*\[.+\]\s*$/.test(l));
  if (end < 0) end = lines.length;
  const todo = new Map(Object.entries(values));
  for (let i = start + 1; i < end; i++) {
    const m = /^\s*([A-Za-z0-9_.]+)\s*=/.exec(lines[i]!);
    const key = m && [...todo.keys()].find((k) => k.toLowerCase() === m[1]!.toLowerCase());
    if (key) {
      lines[i] = `${key}=${todo.get(key)}`;
      todo.delete(key);
    }
  }
  // Insert missing keys after the last non-blank line of the section.
  let at = end;
  while (at > start + 1 && !lines[at - 1]!.trim()) at--;
  lines.splice(at, 0, ...[...todo].map(([k, v]) => `${k}=${v}`));
  return lines.join("\n").replace(/\s*$/, "\n");
}

/** Memory for the Podman VM: about half the RAM, at least 2 GB, at most 12 GB, leaving the rest to Windows. */
export function suggestMemoryGb(totalBytes: number): number {
  const gb = totalBytes / 1024 ** 3;
  return Math.min(12, Math.max(2, Math.floor(gb / 2)));
}

export function memoryOptions(totalBytes: number): number[] {
  const gb = Math.floor(totalBytes / 1024 ** 3);
  const max = Math.max(2, gb - 2);
  return [2, 3, 4, 6, 8, 12, 16, 24, 32].filter((n) => n <= max);
}

/** AC "sleep after" from `powercfg /query ... STANDBYIDLE` (language independent: it is the second-last 0x value). */
export function parseAcSleepSeconds(output: string): number | null {
  const hex = [...output.matchAll(/0x[0-9a-f]{8}/gi)].map((m) => parseInt(m[0], 16));
  return hex.length >= 2 ? hex[hex.length - 2]! : null;
}

/** The Edge/Chrome/winget style "latest release" asset the scripts look for, kept here so tests can pin them. */
export const PATTERNS = {
  git: "^Git-[0-9.]+-64-bit\\.exe$",
  podman: "(setup\\.exe|installer-windows-amd64\\.exe)$",
} as const;

export const COMPOSE_URL = "https://github.com/docker/compose/releases/latest/download/docker-compose-windows-x86_64.exe";
export const AUTOLOGON_URL = "https://live.sysinternals.com/Autologon64.exe";

const binDir = (env: SetupEnv) => join(env.localAppData, "Circe", "bin");
const composeExe = (env: SetupEnv) => join(binDir(env), "docker-compose.exe");

/* ---------------------------------------------------------------------------------------------------------- */
/* Steps                                                                                                       */
/* ---------------------------------------------------------------------------------------------------------- */

const has = async (env: SetupEnv, cmd: string) => (await env.run("where", [cmd], { timeoutMs: 10_000 })).code === 0;

async function version(env: SetupEnv, cmd: string, args: string[]): Promise<string | null> {
  const r = await env.run(cmd, args, { timeoutMs: 20_000 });
  return r.code === 0 ? clean(r.stdout).split("\n")[0]! : null;
}

async function asAdmin(env: SetupEnv, body: string, log: (l: string) => void): Promise<void> {
  const code = await runElevated(env, body, log);
  if (code === -1) throw new Error("Administrator permission was not given.");
  if (code !== 0) throw new Error("The step reported an error. The log above says what failed.");
}

async function asUser(env: SetupEnv, body: string, log: (l: string) => void): Promise<void> {
  if ((await runScript(env, body, log)) !== 0) throw new Error("The step reported an error. The log above says what failed.");
}

export const STEPS: StepDef[] = [
  {
    id: "virtualization",
    title: "Virtualization is on",
    why: "Podman runs your apps inside a small Linux VM, which needs virtualization switched on in the PC's firmware (BIOS).",
    elevated: false,
    manual: "Restart the PC, open the BIOS/UEFI setup (usually Del, F2 or F10 at power-on) and enable Intel VT-x / AMD-V (sometimes called SVM or Virtualization Technology).",
    async detect(env) {
      const r = await env.run("powershell.exe", [...PS_ARGS, "-Command", "$c=Get-CimInstance Win32_ComputerSystem; $p=Get-CimInstance Win32_Processor | Select-Object -First 1; \"$($c.HypervisorPresent)|$($p.VirtualizationFirmwareEnabled)\""], { timeoutMs: 30_000 });
      const [hyper, fw] = clean(r.stdout).split("|");
      if (r.code !== 0 || !hyper) return { status: "todo", detail: "Could not read the setting. If WSL installs fine you can ignore this." };
      if (/true/i.test(hyper)) return { status: "done", detail: "Windows is already running on the hypervisor" };
      if (/true/i.test(fw ?? "")) return { status: "done", detail: "Enabled in the firmware" };
      return { status: "blocked", detail: "Virtualization looks off in the firmware" };
    },
  },
  {
    id: "wsl",
    title: "Windows Subsystem for Linux",
    why: "WSL2 is the Linux layer Podman's VM runs on. Installing it needs administrator rights and a restart.",
    elevated: true,
    action: "Install WSL",
    async detect(env) {
      const r = await env.run("wsl.exe", ["--status"], { timeoutMs: 20_000 });
      if (r.code === 0) {
        clearReboot(env, "wsl");
        return { status: "done", detail: "WSL is installed" };
      }
      if (pendingReboot(env).includes("wsl")) return { status: "needs-reboot", detail: "Installed, waiting for a restart" };
      return { status: "todo", detail: "WSL is not installed" };
    },
    async run(env, log) {
      await asAdmin(env, `Exec 'wsl.exe' @('--install','--no-distribution')\nSay 'WSL is installed. Restart the PC to finish.'`, log);
      markReboot(env, "wsl");
      return { needsReboot: true, message: "Restart the PC, then come back to this page: Circe starts by itself and carries on." };
    },
  },
  {
    id: "git",
    title: "Git for Windows",
    why: "Circe uses Git to fetch your code for every deploy.",
    elevated: true,
    action: "Install Git",
    async detect(env) {
      const v = await version(env, "git", ["--version"]);
      return v ? { status: "done", detail: v } : { status: "todo", detail: "git was not found" };
    },
    async run(env, log) {
      await asAdmin(
        env,
        `if (HasWinget) {
  try { Exec 'winget' @('install','--id','Git.Git','-e','--silent','--accept-package-agreements','--accept-source-agreements') ; Say 'Installed with winget.'; return } catch { Say 'winget did not finish, downloading the installer instead.' }
}
$url = GitHubAsset 'git-for-windows/git' ${psq(PATTERNS.git)}
$f = Join-Path $env:TEMP 'git-setup.exe'
Download $url $f
$p = Start-Process -FilePath $f -ArgumentList '/VERYSILENT','/NORESTART','/NOCANCEL','/SP-' -Wait -PassThru
if ($p.ExitCode -ne 0) { throw "The Git installer exited with code $($p.ExitCode)" }
Say 'Installed.'`,
        log,
      );
      await refreshPath(env, log);
      return {};
    },
  },
  {
    id: "podman",
    title: "Podman",
    why: "Podman is the container engine that runs your apps. No Docker Desktop needed.",
    elevated: true,
    action: "Install Podman",
    needs: ["wsl"],
    async detect(env) {
      const v = (await version(env, "podman", ["--version"])) ?? (await version(env, join(programFiles(env), "RedHat", "Podman", "podman.exe"), ["--version"]));
      return v ? { status: "done", detail: v } : { status: "todo", detail: "podman was not found" };
    },
    async run(env, log) {
      await asAdmin(
        env,
        `if (HasWinget) {
  try { Exec 'winget' @('install','--id','RedHat.Podman','-e','--silent','--accept-package-agreements','--accept-source-agreements') ; Say 'Installed with winget.'; return } catch { Say 'winget did not finish, downloading the installer instead.' }
}
$url = GitHubAsset 'containers/podman' ${psq(PATTERNS.podman)}
$f = Join-Path $env:TEMP 'podman-setup.exe'
Download $url $f
$p = Start-Process -FilePath $f -ArgumentList '/install','/quiet','/norestart' -Wait -PassThru
if ($p.ExitCode -ne 0 -and $p.ExitCode -ne 3010) { throw "The Podman installer exited with code $($p.ExitCode)" }
Say 'Installed.'`,
        log,
      );
      await refreshPath(env, log);
      return {};
    },
  },
  {
    id: "compose",
    title: "Compose provider",
    why: "Compose reads your project's docker-compose file. Circe prefers the official docker-compose, which gives it machine-readable output.",
    elevated: false,
    action: "Install docker-compose",
    needs: ["podman"],
    async detect(env) {
      if (env.exists(composeExe(env))) return { status: "done", detail: composeExe(env) };
      return (await has(env, "docker-compose")) ? { status: "done", detail: "docker-compose is on PATH" } : { status: "todo", detail: "docker-compose was not found" };
    },
    async run(env, log) {
      const exe = composeExe(env);
      await asUser(
        env,
        `$bin = ${psq(binDir(env))}
New-Item -ItemType Directory -Force -Path $bin | Out-Null
$exe = ${psq(exe)}
Download ${psq(COMPOSE_URL)} $exe
Exec $exe @('version')
$p = [Environment]::GetEnvironmentVariable('Path','User')
if (-not (($p -split ';') -contains $bin)) { [Environment]::SetEnvironmentVariable('Path', (($p + '').TrimEnd(';') + ';' + $bin).TrimStart(';'), 'User'); Say 'Added to your PATH.' }
$conf = Join-Path $env:APPDATA 'containers\\containers.conf'
New-Item -ItemType Directory -Force -Path (Split-Path $conf) | Out-Null
$t = ''
if (Test-Path $conf) { $t = Get-Content -Raw -LiteralPath $conf }
if ($t -notmatch 'compose_providers') {
  $line = "compose_providers=['" + $exe + "']" + [Environment]::NewLine + 'compose_warning_logs=false'
  if ($t -match '(?m)^\\[engine\\]') { $t = [regex]::Replace($t, '(?m)^\\[engine\\][ \\t]*\\r?$', ('[engine]' + [Environment]::NewLine + $line), 1) }
  else { $t = ($t.TrimEnd() + [Environment]::NewLine + [Environment]::NewLine + '[engine]' + [Environment]::NewLine + $line + [Environment]::NewLine).TrimStart() }
  Set-Content -LiteralPath $conf -Value $t -Encoding ASCII
  Say "Podman will use $exe"
} else { Say 'containers.conf already names a compose provider; left as it is.' }`,
        log,
      );
      await refreshPath(env, log);
      return {};
    },
  },
  {
    id: "wslconfig",
    title: "Memory limit for the Podman VM",
    why: "Without a limit WSL can take up to half of the PC's RAM and never give it back. A cap keeps Windows and your apps responsive.",
    elevated: false,
    action: "Save limit",
    async detect(env) {
      const text = await env.readText(join(env.home, ".wslconfig"));
      const mem = text ? /^\s*memory\s*=\s*(\S+)/im.exec(text)?.[1] : undefined;
      return mem ? { status: "done", detail: `memory=${mem}` } : { status: "todo", detail: "No memory limit set" };
    },
    params(env) {
      return [
        {
          key: "memoryGb",
          label: "Memory for apps",
          hint: `This PC has ${(env.totalMemBytes / 1024 ** 3).toFixed(0)} GB. Builds of big apps (Next.js) want 4 GB or more.`,
          options: memoryOptions(env.totalMemBytes).map((n) => ({ value: String(n), label: `${n} GB` })),
          value: String(suggestMemoryGb(env.totalMemBytes)),
        },
      ];
    },
    async run(env, log, params) {
      const gb = Number(params.memoryGb) || suggestMemoryGb(env.totalMemBytes);
      const file = join(env.home, ".wslconfig");
      const next = upsertWslConfig((await env.readText(file)) ?? "", { memory: `${gb}GB`, processors: String(Math.max(2, Math.min(env.cpus, 8))) });
      await env.writeText(file, next);
      log(`Wrote ${file}`);
      log("If WSL is already running, run `wsl --shutdown` (or restart) for this to apply.");
      return {};
    },
  },
  {
    id: "machine",
    title: "Podman machine",
    why: "Creates and starts the Linux VM that runs your containers. The first run downloads about 1 GB.",
    elevated: false,
    action: "Create and start",
    needs: ["wsl", "podman", "compose"],
    async detect(env) {
      const r = await env.run("podman", ["machine", "list", "--format", "json"], { timeoutMs: 30_000 });
      if (r.code !== 0) return { status: "todo", detail: "Could not list machines" };
      try {
        const list = JSON.parse(clean(r.stdout) || "[]") as { Name?: string; Running?: boolean }[];
        if (list.length === 0) return { status: "todo", detail: "No machine yet" };
        const up = list.find((m) => m.Running);
        return up ? { status: "done", detail: `${up.Name ?? "machine"} is running` } : { status: "todo", detail: "A machine exists but is stopped" };
      } catch {
        return { status: "todo", detail: "Could not read the machine list" };
      }
    },
    async run(env, log) {
      // Rootless (Podman's default): apps never get administrator rights inside the VM, and it matches how the
      // rest of Circe talks to Podman (plain `podman` as your own user).
      await asUser(
        env,
        `$json = (& podman machine list --format json 2>$null) -join [Environment]::NewLine
$m = @()
if ($json.Trim()) { $m = @($json | ConvertFrom-Json) }
if ($m.Count -eq 0) { Say 'Creating the Podman machine (this downloads about 1 GB)...'; Exec 'podman' @('machine','init') }
if (-not ($m | Where-Object { $_.Running })) { Say 'Starting the machine...'; Exec 'podman' @('machine','start') }
Say 'The Podman machine is running.'`,
        log,
      );
      return {};
    },
  },
  {
    id: "power",
    title: "Never sleep on mains power",
    why: "A server that goes to sleep stops serving. This turns off sleep and hibernation while plugged in (the screen can still turn off).",
    elevated: true,
    action: "Apply power settings",
    async detect(env) {
      const r = await env.run("powercfg", ["/query", "SCHEME_CURRENT", "SUB_SLEEP", "STANDBYIDLE"], { timeoutMs: 20_000 });
      const secs = r.code === 0 ? parseAcSleepSeconds(r.stdout) : null;
      if (secs === null) return { status: "todo", detail: "Could not read the power plan" };
      return secs === 0 ? { status: "done", detail: "Sleep is off on mains power" } : { status: "todo", detail: `Sleeps after ${Math.round(secs / 60)} minutes` };
    },
    async run(env, log) {
      await asAdmin(
        env,
        `Exec 'powercfg' @('/change','standby-timeout-ac','0')
Exec 'powercfg' @('/change','hibernate-timeout-ac','0')
Exec 'powercfg' @('/hibernate','off')
Say 'Sleep and hibernation are off on mains power.'`,
        log,
      );
      return {};
    },
  },
  {
    id: "autologon",
    title: "Sign in automatically after a restart",
    why: "Podman's VM belongs to a signed-in user, so after a power cut your apps only come back if Windows signs in by itself.",
    elevated: false,
    optional: true,
    action: "Open Autologon",
    manual: "Circe cannot set this for you: it needs your Windows password. The button downloads Microsoft's Sysinternals Autologon and opens it; enter your password there. (Or press Win+R, type netplwiz, and untick 'Users must enter a user name and password'.)",
    async detect(env) {
      const al = await env.platform.autologon();
      return al === "yes" ? { status: "done", detail: "Windows signs in automatically" } : { status: "todo", detail: al === "no" ? "Automatic sign-in is off" : "Could not read the setting" };
    },
    async run(env, log) {
      const exe = join(binDir(env), "Autologon64.exe");
      await asUser(
        env,
        `New-Item -ItemType Directory -Force -Path ${psq(binDir(env))} | Out-Null
$exe = ${psq(exe)}
if (-not (Test-Path $exe)) { Download ${psq(AUTOLOGON_URL)} $exe }
Start-Process -FilePath $exe
Say 'Autologon is open. Enter your Windows password there, press Enable, then come back and check again.'`,
        log,
      );
      return {};
    },
  },
  {
    id: "autostart",
    title: "Start Circe when you sign in",
    why: "So the control panel and tray icon are there after every restart, and your apps are brought back up.",
    elevated: false,
    action: "Turn on",
    async detect(env) {
      const r = await env.run("schtasks", ["/query", "/tn", "Circe"], { timeoutMs: 15_000 });
      return r.code === 0 ? { status: "done", detail: "Startup task is registered" } : { status: "todo", detail: "Not registered" };
    },
    async run(env, log) {
      const exe = guiExeFor(env.exe);
      if (!/[\\/]circe(-cli)?\.exe$/i.test(exe)) throw new Error("Install Circe with the installer first; this only works from the installed circe.exe.");
      log(await env.platform.registerAutostart(exe, ["--background"]));
      return {};
    },
  },
];

function programFiles(_env: SetupEnv) {
  return process.env.ProgramFiles ?? "C:\\Program Files";
}

/* ---- reboot bookkeeping, persisted so the wizard continues after a restart ---- */

const REBOOT_KEY = "setup.reboot";
const pendingReboot = (env: SetupEnv): string[] => {
  try {
    return JSON.parse(env.settings.get(REBOOT_KEY) ?? "[]") as string[];
  } catch {
    return [];
  }
};
const markReboot = (env: SetupEnv, id: string) => env.settings.set(REBOOT_KEY, JSON.stringify([...new Set([...pendingReboot(env), id])]));
const clearReboot = (env: SetupEnv, id: string) => {
  if (pendingReboot(env).includes(id)) env.settings.set(REBOOT_KEY, JSON.stringify(pendingReboot(env).filter((x) => x !== id)));
};

/** A fresh install does not reach this process's PATH. Read it from the registry so later steps find the new tools. */
async function refreshPath(env: SetupEnv, log: (l: string) => void) {
  const r = await env.run("powershell.exe", [...PS_ARGS, "-Command", "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')"], { timeoutMs: 20_000 });
  const path = clean(r.stdout);
  if (r.code === 0 && path) {
    process.env.PATH = path;
    log("Refreshed PATH.");
  }
}

/* ---------------------------------------------------------------------------------------------------------- */
/* Manager                                                                                                     */
/* ---------------------------------------------------------------------------------------------------------- */

export interface StepView {
  id: string;
  title: string;
  why: string;
  elevated: boolean;
  optional: boolean;
  action: string | null;
  manual: string | null;
  status: StepStatus;
  detail: string;
  params: StepParam[];
}

export interface LogLine {
  seq: number;
  ts: number;
  line: string;
}

export interface LastResult {
  id: string;
  ok: boolean;
  error?: string;
  needsReboot?: boolean;
  message?: string;
}

const STARTED_KEY = "setup.started";

export class SetupManager {
  private lines: LogLine[] = [];
  private seq = 0;
  private current: string | null = null;
  private last: LastResult | null = null;

  constructor(
    readonly env: SetupEnv,
    private readonly steps: StepDef[] = STEPS,
  ) {}

  get supported() {
    return this.env.os === "windows";
  }

  get running() {
    return this.current;
  }

  private push(line: string) {
    this.lines.push({ seq: ++this.seq, ts: Date.now(), line });
    if (this.lines.length > 3000) this.lines.splice(0, this.lines.length - 2000);
  }

  logSince(since: number) {
    return { lines: this.lines.filter((l) => l.seq > since), seq: this.seq, running: this.current, last: this.last };
  }

  /** Status of every step. A step whose prerequisites are not done is reported as blocked. */
  async list(): Promise<StepView[]> {
    if (!this.supported) {
      return this.steps.map((s) => view(s, { status: "blocked", detail: "Setup is for Windows PCs. This computer is not one." }, this.env));
    }
    const found = new Map<string, Detect>();
    for (const s of this.steps) {
      try {
        found.set(s.id, await s.detect(this.env));
      } catch (e) {
        found.set(s.id, { status: "todo", detail: `Check failed: ${(e as Error).message}` });
      }
    }
    return this.steps.map((s) => {
      const d = found.get(s.id)!;
      if (d.status === "todo") {
        const missing = (s.needs ?? []).map((n) => found.get(n)).find((n) => n && n.status !== "done");
        if (missing) {
          const need = this.steps.find((x) => found.get(x.id) === missing)!;
          return view(s, { status: "blocked", detail: missing.status === "needs-reboot" ? `Restart the PC first (${need.title})` : `Finish "${need.title}" first` }, this.env);
        }
      }
      return view(s, d, this.env);
    });
  }

  /** Everything required is done. */
  async ready(): Promise<boolean> {
    return (await this.list()).every((s) => s.optional || s.status === "done");
  }

  /** True when setup was begun and is not finished: Circe opens the Setup page by itself after a restart. */
  async shouldResume(): Promise<boolean> {
    if (!this.supported || this.env.settings.get(STARTED_KEY) !== "1") return false;
    return !(await this.ready());
  }

  /** Starts a step in the background. Poll `logSince` for output. */
  async start(id: string, params: Record<string, string> = {}): Promise<void> {
    const step = this.steps.find((s) => s.id === id);
    if (!step?.run) throw new Error("unknown step");
    if (!this.supported) throw new Error("Setup only runs on Windows");
    if (this.current) throw new Error("another step is still running");
    const now = (await this.list()).find((s) => s.id === id)!;
    if (now.status === "blocked") throw new Error(now.detail);
    this.current = id;
    this.last = null;
    this.env.settings.set(STARTED_KEY, "1");
    this.push(`--- ${step.title} ---`);
    void (async () => {
      try {
        const out = await step.run!(this.env, (l) => this.push(l), params);
        this.last = { id, ok: true, needsReboot: out.needsReboot, message: out.message };
        this.push(out.needsReboot ? "Done. A restart is needed." : "Done.");
      } catch (e) {
        this.last = { id, ok: false, error: (e as Error).message };
        this.push(`Failed: ${(e as Error).message}`);
      } finally {
        this.current = null;
      }
    })();
  }
}

function view(s: StepDef, d: Detect, env: SetupEnv): StepView {
  return {
    id: s.id,
    title: s.title,
    why: s.why,
    elevated: s.elevated,
    optional: !!s.optional,
    action: s.run ? (s.action ?? "Run") : null,
    manual: d.status === "done" ? null : (s.manual ?? null),
    status: d.status,
    detail: d.detail,
    params: s.params && d.status !== "done" ? s.params(env) : [],
  };
}

/* ---------------------------------------------------------------------------------------------------------- */
/* Wiring                                                                                                      */
/* ---------------------------------------------------------------------------------------------------------- */

export function realEnv(ctx: Ctx): SetupEnv {
  const home = process.env.USERPROFILE ?? os.homedir();
  return {
    os: ctx.platform.os,
    run: (cmd, args, o) => run(cmd, args, o),
    dataDir: ctx.cfg.dataDir,
    home,
    localAppData: process.env.LOCALAPPDATA ?? join(home, "AppData", "Local"),
    appData: process.env.APPDATA ?? join(home, "AppData", "Roaming"),
    totalMemBytes: os.totalmem(),
    cpus: os.cpus().length,
    exe: process.execPath,
    platform: ctx.platform,
    settings: { get: (k) => ctx.store.getSetting(k), set: (k, v) => ctx.store.setSetting(k, v) },
    exists: existsSync,
    readText: async (p) => (existsSync(p) ? readFile(p, "utf8") : null),
    writeText: async (p, t) => {
      await mkdir(dirname(p), { recursive: true });
      await writeFile(p, t);
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
}

const managers = new WeakMap<Ctx, SetupManager>();

/** One manager per context, so the server and the GUI host (which asks `shouldResume`) share state. */
export function setupFor(ctx: Ctx): SetupManager {
  let m = managers.get(ctx);
  if (!m) managers.set(ctx, (m = new SetupManager(realEnv(ctx))));
  return m;
}

/** /api/setup routes. They sit behind the session check like every other route. */
export function registerSetup(app: Hono<any>, ctx: Ctx) {
  const setup = setupFor(ctx);
  const who = (c: Context) => c.get("user") as string;

  app.get("/api/setup", async (c) => {
    const steps = await setup.list();
    const checks = setup.supported ? await ctx.hostChecks(c.req.query("refresh") === "1") : [];
    const ready = steps.every((s) => s.optional || s.status === "done") && !checks.some((k) => k.status === "fail");
    return c.json({ supported: setup.supported, steps, checks, ready, ...setup.logSince(Number.MAX_SAFE_INTEGER), exe: basename(setup.env.exe) });
  });

  app.get("/api/setup/log", (c) => c.json(setup.logSince(Number(c.req.query("since")) || 0)));

  app.post("/api/setup/steps/:id/run", async (c) => {
    const b = (await c.req.json().catch(() => ({}))) as { params?: Record<string, unknown> };
    const params = Object.fromEntries(Object.entries(b.params ?? {}).map(([k, v]) => [k, String(v)]));
    try {
      await setup.start(c.req.param("id"), params);
      ctx.store.audit(who(c), "setup.run", c.req.param("id"));
      return c.json({ ok: true });
    } catch (e) {
      return c.json({ error: (e as Error).message }, 409);
    }
  });
}
