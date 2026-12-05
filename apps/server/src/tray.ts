/**
 * The tray icon. A hidden PowerShell process hosts a System.Windows.Forms.NotifyIcon and talks to the server
 * over the localhost control channel (see local.ts). PowerShell instead of bun:ffi because it needs no native
 * calls we cannot test from Linux, and ships with every Windows. The cost is ~40 MB of RAM and a second
 * process; it exits by itself when the server stops answering or its parent process is gone.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const TRAY_SCRIPT = `param([int]$Port, [string]$Token, [string]$Exe, [int]$ParentPid)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$base = "http://127.0.0.1:$Port/api/_local"
$headers = @{ 'X-Circe-Local' = $Token }

function Call([string]$Path, [string]$Method = 'GET', $Body = $null) {
  try {
    if ($Body -ne $null) {
      return Invoke-RestMethod -UseBasicParsing -Uri "$base/$Path" -Method $Method -Headers $headers -ContentType 'application/json' -Body ($Body | ConvertTo-Json -Compress) -TimeoutSec 5
    }
    return Invoke-RestMethod -UseBasicParsing -Uri "$base/$Path" -Method $Method -Headers $headers -TimeoutSec 5
  } catch { return $null }
}

$ni = New-Object System.Windows.Forms.NotifyIcon
try { $ni.Icon = [System.Drawing.Icon]::ExtractAssociatedIcon($Exe) } catch { $ni.Icon = [System.Drawing.SystemIcons]::Application }
$ni.Text = 'Circe'
$ni.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$open = $menu.Items.Add('Open Circe')
$open.Font = New-Object System.Drawing.Font($open.Font, [System.Drawing.FontStyle]::Bold)
$setup = $menu.Items.Add('Check this PC')
$auto = New-Object System.Windows.Forms.ToolStripMenuItem('Start with Windows')
[void]$menu.Items.Add($auto)
[void]$menu.Items.Add('-')
$quit = $menu.Items.Add('Quit Circe (apps keep running)')
$ni.ContextMenuStrip = $menu

$open.add_Click({ [void](Call 'open' 'POST' @{}) })
$ni.add_DoubleClick({ [void](Call 'open' 'POST' @{}) })
$setup.add_Click({ [void](Call 'open' 'POST' @{ hash = '#/setup' }) })
$menu.add_Opening({ $s = Call 'autostart'; if ($s) { $auto.Checked = [bool]$s.enabled } })
$auto.add_Click({ [void](Call 'autostart' 'POST' @{ enabled = (-not $auto.Checked) }) })
$quit.add_Click({
  [void](Call 'quit' 'POST' @{})
  $ni.Visible = $false
  [System.Windows.Forms.Application]::Exit()
})

$script:fails = 0
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 3000
$timer.add_Tick({
  if (Call 'ping') { $script:fails = 0 } else { $script:fails++ }
  $gone = -not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)
  if ($gone -or $script:fails -ge 3) {
    $ni.Visible = $false
    [System.Windows.Forms.Application]::Exit()
  }
})
$timer.Start()
[System.Windows.Forms.Application]::Run()
$ni.Dispose()
`;

export interface TrayOptions {
  dataDir: string;
  port: number;
  token: string;
  exe: string;
  parentPid: number;
}

/** The command line that starts the tray helper. Pure, so it is tested. */
export function trayCommand(scriptPath: string, o: TrayOptions): string[] {
  return ["powershell.exe", "-NoProfile", "-NonInteractive", "-STA", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-File", scriptPath, "-Port", String(o.port), "-Token", o.token, "-Exe", o.exe, "-ParentPid", String(o.parentPid)];
}

export interface TrayHandle {
  stop(): void;
}

type Spawn = (cmd: string[]) => { kill(): void };

/** Start the tray helper. Windows only; anywhere else it returns null. */
export async function startTray(o: TrayOptions, platform: string = process.platform, spawn: Spawn = (cmd) => Bun.spawn(cmd, { stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true })): Promise<TrayHandle | null> {
  if (platform !== "win32") return null;
  const dir = join(o.dataDir, "tray");
  await mkdir(dir, { recursive: true });
  const script = join(dir, "tray.ps1");
  await writeFile(script, "\uFEFF" + TRAY_SCRIPT);
  const child = spawn(trayCommand(script, o));
  return { stop: () => child.kill() };
}
