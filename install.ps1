<#
.SYNOPSIS
  Builds and installs Replay Inspector: the Beat Saber 1.40.8 recording mod + the desktop replay viewer.

.EXAMPLE
  ./install.ps1
  ./install.ps1 -BeatSaberDir "D:\Games\Beat Saber" -ViewerDir "D:\Tools\ReplayInspector" -NoShortcut
#>
param(
    [string]$BeatSaberDir = "$env:USERPROFILE\BSManager\BSInstances\1.40.8",
    [string]$ViewerDir = "$env:USERPROFILE\tools\BSReplayInspector",
    [int]$Port = 5317,
    [switch]$NoShortcut
)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot

if (-not (Test-Path "$BeatSaberDir\Beat Saber_Data\Managed\Main.dll")) { throw "Beat Saber not found at '$BeatSaberDir'" }
if (-not (Test-Path "$BeatSaberDir\Plugins\SiraUtil.dll")) { throw "SiraUtil is required in '$BeatSaberDir\Plugins' (install it with BSManager / ModAssistant)" }

Write-Host "Building mod against $BeatSaberDir ..."
dotnet build "$root\src\ReplayInspector\ReplayInspector.csproj" -c Release -p:BeatSaberDir="$BeatSaberDir" --nologo -v q
if ($LASTEXITCODE) { throw 'Mod build failed' }
Copy-Item "$root\src\ReplayInspector\bin\Release\ReplayInspector.dll" "$BeatSaberDir\Plugins\" -Force
Write-Host "  mod    -> $BeatSaberDir\Plugins\ReplayInspector.dll"

Write-Host 'Publishing viewer ...'
$running = Get-Process ReplayInspectorViewer -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($ViewerDir, 'OrdinalIgnoreCase') }
if ($running) { Write-Host '  stopping the running viewer first'; $running | Stop-Process -Force; Start-Sleep -Milliseconds 500 }
dotnet publish "$root\src\ReplayViewer\ReplayViewer.csproj" -c Release -o $ViewerDir --nologo -v q
if ($LASTEXITCODE) { throw 'Viewer publish failed' }

$replays = Join-Path $BeatSaberDir 'UserData\ReplayInspector\Replays'
New-Item -ItemType Directory -Force $replays | Out-Null
[ordered]@{ replayFolders = @($replays); port = $Port; openBrowser = $true } |
    ConvertTo-Json | Set-Content -Encoding UTF8 (Join-Path $ViewerDir 'ReplayInspectorViewer.json')
Write-Host "  viewer -> $ViewerDir\ReplayInspectorViewer.exe (replays: $replays)"

if (-not $NoShortcut) {
    $lnk = Join-Path ([Environment]::GetFolderPath('Programs')) 'Beat Saber Replay Inspector.lnk'
    $shell = New-Object -ComObject WScript.Shell
    $s = $shell.CreateShortcut($lnk)
    $s.TargetPath = Join-Path $ViewerDir 'ReplayInspectorViewer.exe'
    $s.WorkingDirectory = $ViewerDir
    $s.Description = 'Inspect Beat Saber replays recorded by the Replay Inspector mod'
    $s.Save()
    Write-Host "  Start menu shortcut -> $lnk"
}

Write-Host ''
Write-Host 'Done. Restart Beat Saber to load the mod; every play is saved automatically.'
Write-Host "Open the viewer from the Start menu ('Beat Saber Replay Inspector') or run $ViewerDir\ReplayInspectorViewer.exe"
