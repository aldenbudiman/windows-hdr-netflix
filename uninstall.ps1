# Removes HDR Button for the current user.
#   powershell -ExecutionPolicy Bypass -File .\uninstall.ps1
# Use the same -Dir you gave install.ps1, if any.
param([string]$Dir = (Join-Path $env:LOCALAPPDATA 'HDRToggle'))

Get-Process HDRTray, HDRNetflixHost -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Milliseconds 500

Remove-Item 'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.hdrbutton.netflix' -Recurse -ErrorAction SilentlyContinue
Remove-Item 'HKCU:\Software\HDRButton' -Recurse -ErrorAction SilentlyContinue
Remove-Item (Join-Path ([Environment]::GetFolderPath('Startup')) 'HDR Button.lnk') -ErrorAction SilentlyContinue

# Only delete the folder if it really is an HDR Button install
if (Test-Path (Join-Path $Dir 'HDRTray.exe')) { Remove-Item $Dir -Recurse -Force }

Write-Host 'HDR Button is removed.'
Write-Host 'Also remove "HDR button for Netflix" from edge://extensions.'
Write-Host 'If HDR is still on, turn it off with Win+Alt+B or in Settings > System > Display.'
