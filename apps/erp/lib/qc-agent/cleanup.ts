// "Ready for the customer": what a laptop removes once its Auto Check is SAVED
// in the ERP. Run by the Auto Check script the moment it sees the save, or --
// if the laptop was off -- by the "rejoin after restart" task at the next
// sign-in (the ERP answers a saved run's line with this script).
//
// Only the hidden things Auto Check / the pen drive created: the rejoin task,
// the desktop shortcut, its temp, setup and driver folders and the PowerShell
// history lines with our address. The DB account, its sign-in and the shop
// Wi-Fi STAY -- owner's decision (2026-12-04): the customer changes them. While
// Microsoft 365 is still installing from C:\ProgramData\DBOfficeSetup, that
// folder and the rejoin task stay, so it is finished at the next sign-in.
//
// Windows PowerShell 5.1, ASCII, no backticks, no dollar-brace.

const CLEANUP = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
foreach ($dsk in @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('CommonDesktopDirectory'))) { if ($dsk) { Remove-Item (Join-Path $dsk 'DB Auto Check.lnk') -Force } }
foreach ($p in @('C:\DBDrivers', 'C:\DBSetup', ($env:SystemDrive + '\dbqc_upd'), ($env:SystemDrive + '\dbqc_cat'))) { Remove-Item $p -Recurse -Force }
Get-ChildItem $env:TEMP -Filter 'dbqc_*' | Remove-Item -Recurse -Force
$hist = Join-Path $env:APPDATA 'Microsoft\Windows\PowerShell\PSReadLine\ConsoleHost_history.txt'
if (Test-Path $hist) { $keep = @(Get-Content $hist | Where-Object { $_ -notmatch 'digitalbluez' }); Set-Content $hist $keep }
$officeBusy = $false
foreach ($pr in @(Get-Process -Name setup)) { if ("$($pr.Path)" -like '*DBOfficeSetup*') { $officeBusy = $true } }
if ($officeBusy) {
  Write-Host '  Cleaned up. Microsoft 365 is still installing - its setup files are removed at the next sign-in.' -ForegroundColor Yellow
} else {
  Remove-Item 'C:\ProgramData\DBOfficeSetup' -Recurse -Force
  Unregister-ScheduledTask -TaskName 'DB Auto Check' -Confirm:$false
  Write-Host '  Cleaned up for the customer: Auto Check files and shortcut removed.' -ForegroundColor Green
}
`

export function buildCleanupPs(): string {
  return CLEANUP.replace(/\r?\n/g, '\r\n')
}
