# lightsout-harness: one-line setup for Windows. Open PowerShell (not as Administrator) and run:
#
#   irm https://raw.githubusercontent.com/ichillous/lightsout-harness/main/install.ps1 | iex
#
# With options, for example the extra (Graphify; Neo4j is part of the default setup):
#
#   & ([scriptblock]::Create((irm https://raw.githubusercontent.com/ichillous/lightsout-harness/main/install.ps1))) -Full
#
# It makes sure Node.js and Git are here (npx needs Node first), then hands over to
# `lightsout-harness setup`, which installs the rest, walks through the sign-ins and sets up your repo.
# Safe to run again: anything already installed is skipped.
# Environment: LIGHTSOUT_PACKAGE (package spec to run; default github:ichillous/lightsout-harness),
#              LIGHTSOUT_LOCAL (local checkout, for testing).
param(
  [switch]$Full,
  [switch]$DryRun,
  [switch]$NoSignIn,
  [switch]$NoInit
)

if ($env:LIGHTSOUT_DRY_RUN -eq '1') { $DryRun = $true }

function Say([string]$m) { Write-Host "`n==> $m" -ForegroundColor Cyan }
function Note([string]$m) { Write-Host "    $m" }
# Stops with a plain message. Never `exit` here: under `irm | iex` that would close the user's window.
function Stop-Setup([string]$m) { throw [System.OperationCanceledException]::new($m) }
function Have([string]$n) { [bool](Get-Command $n -ErrorAction SilentlyContinue) }

function Update-SessionPath {
  # Installers change PATH for new windows only; pull it into this one too.
  $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $user = [Environment]::GetEnvironmentVariable('Path', 'User')
  $extra = @("$env:USERPROFILE\.local\bin", "$env:ProgramFiles\nodejs", "$env:ProgramFiles\Git\cmd", "$env:LOCALAPPDATA\Microsoft\WinGet\Links")
  $env:Path = (@($extra) + ($machine -split ';') + ($user -split ';') + ($env:Path -split ';') | Where-Object { $_ } | Select-Object -Unique) -join ';'
}

function Test-NodeOk {
  if (-not (Have 'node')) { return $false }
  $v = (& node -p "process.versions.node" 2>&1 | Select-Object -First 1)
  if ($v -isnot [string]) { return $false }
  if (-not $v) { return $false }
  $p = $v.Split('.') | ForEach-Object { [int]$_ }
  return ($p[0] -gt 18) -or ($p[0] -eq 18 -and $p[1] -ge 17)
}

function Install-WithWinget([string]$id, [string]$what) {
  Say "Installing $what"
  $wingetArgs = @('install', '--id', $id, '-e', '--source', 'winget', '--accept-package-agreements', '--accept-source-agreements')
  if ($DryRun) { Note "would run: winget $($wingetArgs -join ' ')"; return }
  & winget @wingetArgs
  # 0 = installed; -1978335189 = already installed / no newer version.
  if ($LASTEXITCODE -ne 0 -and $LASTEXITCODE -ne -1978335189) { Note "winget finished with code $LASTEXITCODE." }
  Update-SessionPath
}

function Invoke-LightsoutSetup {
  # Set here, not at the top: under `irm | iex` a top-level setting would stay in the user's window.
  $ErrorActionPreference = 'Stop'
  try {
    Say "lightsout-harness setup for Windows ($env:PROCESSOR_ARCHITECTURE)"
    if ($DryRun) { Note 'Dry run: nothing is installed.' }
    Update-SessionPath

    $needGit = -not (Have 'git')
    $needNode = -not (Test-NodeOk)
    if (($needGit -or $needNode) -and -not (Have 'winget')) {
      $msg = "Windows' app installer (winget) is missing. Open the Microsoft Store, search for 'App Installer', click Update or Get, then run this same command again."
      if ($DryRun) { Note "would stop here: $msg" } else { Stop-Setup $msg }
    }
    if (-not $DryRun) { Note 'These are free tools. Each comes with its own license, which you accept by installing it.' }

    # 1. Git (keeps every version of your code; Claude Code also uses its Git Bash).
    if (-not $needGit) { Note 'Git: already installed.' } else { Install-WithWinget 'Git.Git' 'Git (keeps every version of your code). Windows may ask "Do you want to allow this app to make changes?": click Yes.' }

    # 2. Node.js (npx needs it).
    if (-not $needNode) { Note "Node.js $(& node --version): already installed." } else { Install-WithWinget 'OpenJS.NodeJS.LTS' 'Node.js (runs the setup). If Windows asks to allow changes, click Yes.' }
    if (-not $DryRun -and -not (Test-NodeOk)) { Stop-Setup "Node.js didn't install. Close this window, open a new PowerShell and run this again." }

    # 3. Hand over to `lightsout-harness setup`.
    $setupArgs = @('setup')
    if ($Full) { $setupArgs += '--full' }
    if ($DryRun) { $setupArgs += '--dry-run' }
    if ($NoSignIn) { $setupArgs += '--no-sign-in' }
    if ($NoInit) { $setupArgs += '--no-init' }

    if ($env:LIGHTSOUT_LOCAL) {
      $exe = 'node'
      $cmdArgs = @((Join-Path $env:LIGHTSOUT_LOCAL 'cli\lightsout-harness.js')) + $setupArgs
    } else {
      # Straight from the GitHub repo, never "whatever has this name on npm".
      $pkg = if ($env:LIGHTSOUT_PACKAGE) { $env:LIGHTSOUT_PACKAGE } else { 'github:ichillous/lightsout-harness' }
      # npx.cmd, not npx: the .ps1 shim is blocked on PCs where scripts are turned off.
      $exe = 'npx.cmd'
      $cmdArgs = @('-y', $pkg) + $setupArgs
    }

    Say "Running: $exe $($cmdArgs -join ' ')"
    if ($DryRun -and -not (Test-NodeOk)) { Note 'would run it once Node.js is installed'; $global:LightsoutExit = 0; return }
    # Not captured, so the setup talks straight to this window (sign-ins need that).
    & $exe @cmdArgs
    $global:LightsoutExit = $LASTEXITCODE
  } catch [System.OperationCanceledException] {
    Write-Host "`nSetup stopped: $($_.Exception.Message)" -ForegroundColor Yellow
    $global:LightsoutExit = 1
  }
}

$global:LightsoutExit = 1
Invoke-LightsoutSetup
# Run as a file (-File, CI): report the exit code. Run with `irm | iex`: keep the window open.
if ($PSCommandPath) { exit $global:LightsoutExit } else { $global:LASTEXITCODE = $global:LightsoutExit }
