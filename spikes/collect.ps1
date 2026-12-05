# Circe: first look at this PC. Read-only. No installs, no changes, no secrets collected.
#   powershell -ExecutionPolicy Bypass -File .\collect.ps1 -ProjectDir C:\pava-hardware
# Writes circe-collect.txt next to this script. Paste its contents back.
# (ASCII only on purpose: Windows PowerShell 5.1 misreads UTF-8 files that have no BOM.)
param([string]$ProjectDir = 'C:\pava-hardware', [string]$Project = 'pava')
$ErrorActionPreference = 'Continue'
$out = New-Object System.Collections.Generic.List[string]
function Say($s) { $out.Add([string]$s); Write-Host $s }
function Section($t) { Say ''; Say "== $t" }
function Try-Run($label, [scriptblock]$b) {
    try { $r = & $b 2>&1 | Out-String; Say ("{0}: {1}" -f $label, $r.Trim()) }
    catch { Say ("{0}: ERROR {1}" -f $label, $_.Exception.Message) }
}

Section 'System'
Try-Run 'Windows'   { (Get-CimInstance Win32_OperatingSystem | ForEach-Object { "$($_.Caption) build $($_.BuildNumber)" }) }
Try-Run 'PowerShell' { $PSVersionTable.PSVersion.ToString() }
Try-Run 'RAM (GB)'  { [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB, 1) }
Try-Run 'Free C: (GB)' { [math]::Round((Get-PSDrive C).Free / 1GB, 1) }
Try-Run 'User'      { "$env:USERDOMAIN\$env:USERNAME" }

Section 'Tools'
Try-Run 'podman'    { podman --version }
Try-Run 'compose'   { podman compose version }
Try-Run 'git'       { git --version }
Try-Run 'rclone'    { (rclone version | Select-Object -First 1) }
Try-Run 'bun'       { bun --version }

Section 'Podman machine'
Try-Run 'machines'  { podman machine list --format json }
Try-Run 'wslconfig' { Get-Content "$env:USERPROFILE\.wslconfig" }
Try-Run 'wsl'       { wsl --status }

Section 'Containers (names, images, status, compose labels only)'
try {
    $ps = podman ps -a --format json | ConvertFrom-Json
    foreach ($c in $ps) {
        $l = $c.Labels
        Say ("{0}  image={1}  state={2}  status={3}" -f ($c.Names -join ','), $c.Image, $c.State, $c.Status)
        Say ("    project={0} service={1} depends_on={2}" -f $l.'com.docker.compose.project', $l.'com.docker.compose.service', $l.'com.docker.compose.depends_on')
        Say ("    working_dir={0}" -f $l.'com.docker.compose.project.working_dir')
        Say ("    config_files={0}" -f $l.'com.docker.compose.project.config_files')
        Say ("    env_file={0}" -f $l.'com.docker.compose.project.environment_file')
        Say ("    config-hash={0}" -f $l.'com.docker.compose.config-hash')
    }
} catch { Say "ERROR reading containers: $($_.Exception.Message)" }

Section 'Would compose recreate anything? (compare hashes)'
try {
    Push-Location $ProjectDir
    $now = podman compose -p $Project config --hash '*' 2>$null
    Say "compose says now:"
    $now | ForEach-Object { Say "    $_" }
    Pop-Location
} catch { Say "ERROR: $($_.Exception.Message)" }

Section 'Compose JSON output (first 25 lines)'
try {
    Push-Location $ProjectDir
    $j = podman compose -p $Project config --format json 2>$null
    $j | Select-Object -First 25 | ForEach-Object { Say "    $_" }
    Pop-Location
} catch { Say "ERROR: $($_.Exception.Message)" }

Section 'Start at boot'
Try-Run 'AutoAdminLogon' { (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon').AutoAdminLogon }
Try-Run 'DefaultUserName' { (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon').DefaultUserName }
Try-Run 'Tasks' { Get-ScheduledTask | Where-Object { $_.TaskName -match 'Pava|Circe|Reploy' } | ForEach-Object { "$($_.TaskName) state=$($_.State)" } }
Try-Run 'Sleep (AC)' { powercfg /query SCHEME_CURRENT SUB_SLEEP STANDBYIDLE | Select-String 'Current AC' }
Try-Run 'Last boot' { (Get-CimInstance Win32_OperatingSystem).LastBootUpTime }
Try-Run 'Unexpected shutdowns (last 5)' { Get-WinEvent -FilterHashtable @{LogName='System'; Id=41,6008} -MaxEvents 5 -ErrorAction SilentlyContinue | ForEach-Object { "$($_.TimeCreated) id=$($_.Id)" } }

$file = Join-Path $PSScriptRoot 'circe-collect.txt'
$out | Set-Content -Path $file -Encoding UTF8
Say ''
Say "Saved to $file"
