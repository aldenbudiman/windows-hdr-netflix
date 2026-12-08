# Installs HDR Button for the current user. No admin rights needed.
#   powershell -ExecutionPolicy Bypass -File .\install.ps1
# Uses the ready-made programs in .\bin (the download from Releases). Without them, it builds
# the programs from source first, which needs Rust (https://rustup.rs).
# Optional: -Dir <folder> to install somewhere else (default %LOCALAPPDATA%\HDRToggle).
param([string]$Dir = (Join-Path $env:LOCALAPPDATA 'HDRToggle'))
$ErrorActionPreference = 'Stop'

$bin = Join-Path $PSScriptRoot 'bin'
if (-not (Test-Path (Join-Path $bin 'HDRTray.exe'))) {
    if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
        throw 'This folder has no ready-made programs, and Rust is not installed to build them. Download the ready-made version from the Releases page, or install Rust from https://rustup.rs and run this again.'
    }
    Write-Host 'Building with Rust...'
    # Build from the project folder, so Cargo picks up .cargo\config.toml.
    Push-Location $PSScriptRoot
    try {
        $ErrorActionPreference = 'Continue' # Cargo prints its progress on stderr
        cargo build --release
        $built = $LASTEXITCODE -eq 0
    } finally {
        $ErrorActionPreference = 'Stop'
        Pop-Location
    }
    if (-not $built) { throw 'The build failed.' }
    $bin = Join-Path $PSScriptRoot 'target\release'
}

# Stop running copies so their files can be replaced
Get-Process HDRTray, HDRNetflixHost -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Milliseconds 500

$helper = Join-Path $Dir 'Netflix\helper'
$addon = Join-Path $Dir 'Netflix\addon'
New-Item -ItemType Directory -Force $helper, $addon | Out-Null
Copy-Item (Join-Path $bin 'HDRTray.exe') $Dir -Force
Copy-Item (Join-Path $bin 'HDRNetflixHost.exe'), (Join-Path $PSScriptRoot 'helper\com.hdrbutton.netflix.json') $helper -Force
Copy-Item (Join-Path $PSScriptRoot 'addon\*') $addon -Recurse -Force
# Downloaded files are marked as coming from the internet. The installed copies don't need the mark.
Get-ChildItem $Dir -Recurse -File | Unblock-File

# Let Edge start the helper program (native messaging host)
$hostManifest = Join-Path $helper 'com.hdrbutton.netflix.json'
New-Item -Path 'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.hdrbutton.netflix' -Value $hostManifest -Force | Out-Null

# Start the tray button when you sign in
$shell = New-Object -ComObject WScript.Shell
$lnk = $shell.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Startup')) 'HDR Button.lnk'))
$lnk.TargetPath = Join-Path $Dir 'HDRTray.exe'
$lnk.WorkingDirectory = $Dir
$lnk.Description = 'HDR on/off button'
$lnk.Save()

Start-Process (Join-Path $Dir 'HDRTray.exe')

Write-Host ''
Write-Host 'HDR Button is installed and running in the tray.'
Write-Host ''
Write-Host 'Last step, for automatic HDR in Netflix: add the add-on to Edge.'
Write-Host '  1. Open edge://extensions'
Write-Host '  2. Turn on "Developer mode"'
Write-Host '  3. Click "Load unpacked" and choose this folder:'
Write-Host "     $addon"
Write-Host '  4. Restart the Netflix app.'
