// firstlogon.ps1 -- the first time Windows (installed from the DB pen drive)
// logs in as DB, unattend.xml starts this from C:\DBSetup. It installs Chrome
// (offline MSI), makes Chrome the default browser, joins the shop Wi-Fi,
// installs Microsoft 365 from Microsoft's servers (Office Deployment Tool --
// it can only be prepared on Windows, so the pen drive carries just the
// installer), starts an Auto Check run with the pen drive's key,
// DELETES the key and C:\DBSetup (the key never stays on a laptop we sell),
// then runs the normal Auto Check script.
//
// Windows PowerShell 5.1, ASCII, no backticks, no dollar-brace.

const FIRSTLOGON = String.raw`
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}
$Base = '__BASE__'
$S = 'C:\DBSetup'
try { $host.UI.RawUI.WindowTitle = 'DB setup' } catch {}
function Say($t, $c) { if (-not $c) { $c = 'White' }; Write-Host ('  ' + $t) -ForegroundColor $c }

Say ''
Say 'DB pen drive - finishing this laptop. Leave this window open.' Cyan
Say ''

# The key goes into memory at once and its file is deleted, whatever happens next.
$key = ''
$kf = Join-Path $S 'key.txt'
if (Test-Path $kf) { $key = ('' + (Get-Content $kf -TotalCount 1)).Trim().ToUpper(); Remove-Item $kf -Force -ErrorAction SilentlyContinue }

# No automatic drive encryption: with a local account its recovery key is saved
# nowhere (unattend.xml blocks it too; this catches one that started anyway).
reg add 'HKLM\SYSTEM\CurrentControlSet\Control\BitLocker' /v PreventDeviceEncryption /t REG_DWORD /d 1 /f | Out-Null
try { $bl = Get-BitLockerVolume -MountPoint 'C:' -ErrorAction Stop; if ("$($bl.VolumeStatus)" -ne 'FullyDecrypted') { Disable-BitLocker -MountPoint 'C:' | Out-Null } } catch {}

# 1. Chrome (offline installer).
$msi = Join-Path $S 'chrome.msi'
if (Test-Path $msi) {
  Say 'Installing Google Chrome...'
  Start-Process msiexec.exe -ArgumentList @('/i', ('"' + $msi + '"'), '/qn', '/norestart') -Wait
}

# 3. Chrome as the default browser. Windows applies this policy at the next
#    sign-in; a one-time task removes the policy 10 minutes after a sign-in so
#    the customer can still choose another browser later.
$assoc = Join-Path $S 'chrome-assoc.xml'
if (Test-Path $assoc) {
  $keep = 'C:\Windows\System32\DBDefaultApps.xml'
  Copy-Item $assoc $keep -Force
  reg add 'HKLM\SOFTWARE\Policies\Microsoft\Windows\System' /v DefaultAssociationsConfiguration /t REG_SZ /d $keep /f | Out-Null
  $cmd = 'cmd /c reg delete HKLM\SOFTWARE\Policies\Microsoft\Windows\System /v DefaultAssociationsConfiguration /f & del /f /q ' + $keep + ' & schtasks /Delete /TN DBDefaultBrowserDone /F'
  schtasks /Create /TN DBDefaultBrowserDone /SC ONLOGON /DELAY 0010:00 /RU SYSTEM /RL HIGHEST /TR $cmd /F | Out-Null
}

# 4. Internet: the shop Wi-Fi from the pen drive, else LAN / phone hotspot.
$wifi = Join-Path $S 'wifi.xml'
if (Test-Path $wifi) {
  try {
    $name = ([xml](Get-Content $wifi -Raw)).WLANProfile.name
    netsh wlan add profile ('filename=' + $wifi) user=all | Out-Null
    netsh wlan connect ('name=' + $name) | Out-Null
  } catch {}
}
$online = $false
$waited = 0
while (-not $online) {
  try { $null = Invoke-WebRequest -Uri ($Base + '/q/go') -UseBasicParsing -TimeoutSec 8; $online = $true } catch {}
  if (-not $online) {
    if ($waited -eq 60) {
      Say 'No internet yet. Plug in a LAN cable, or connect a phone by USB and turn on USB tethering.' Yellow
      Say '(If Wi-Fi does not show up at all, its driver is missing - LAN or USB tethering will work.)' Yellow
    }
    Start-Sleep 5
    $waited += 5
  }
}
Say 'Internet OK.' Green
# Activate with the Windows key built into the BIOS (if there is one).
Start-Process cscript.exe -ArgumentList @('//nologo', (Join-Path $env:SystemRoot 'System32\slmgr.vbs'), '/ato') -WindowStyle Hidden

# Microsoft 365 from Microsoft's servers (about 3 GB; not activated -- the customer signs in).
$odt = Join-Path $S 'office\setup.exe'
if ((Test-Path $odt) -and (Test-Path (Join-Path $S 'office\office.xml'))) {
  # Runs on its own while Auto Check starts; it needs its files, so they are
  # moved out of C:\DBSetup (deleted below) first.
  $ofs = 'C:\ProgramData\DBOfficeSetup'
  New-Item -ItemType Directory -Force -Path $ofs | Out-Null
  Copy-Item (Join-Path $S 'office\*') $ofs -Force
  Say 'Installing Microsoft 365 in the background (10-20 minutes, downloads from Microsoft)...'
  $cmd = '"' + $ofs + '\setup.exe" /configure office.xml & rd /s /q "' + $ofs + '"'
  Start-Process cmd.exe -ArgumentList @('/c', $cmd) -WorkingDirectory $ofs -WindowStyle Hidden
}

# 5. Start Auto Check with the pen drive's key.
$code = ''
if ($key) {
  $sn = ''; $mf = ''; $md = ''
  try { $sn = '' + (Get-CimInstance Win32_BIOS).SerialNumber } catch {}
  try { $cs = Get-CimInstance Win32_ComputerSystem; $mf = '' + $cs.Manufacturer; $md = '' + $cs.Model } catch {}
  $body = @{ key = $key; purpose = 'entry'; serial = $sn.Trim(); manufacturer = $mf.Trim(); model = $md.Trim(); complaints = '' } | ConvertTo-Json -Compress
  for ($try = 0; $try -lt 20 -and -not $code; $try++) {
    try {
      $r = Invoke-RestMethod -Method Post -Uri ($Base + '/q/usb/start') -ContentType 'application/json' -Body $body -UseBasicParsing -TimeoutSec 30
      $code = '' + $r.code
    } catch {
      $msg = ''
      try { $msg = '' + ($_.ErrorDetails.Message | ConvertFrom-Json).error } catch {}
      if ($msg) { Say $msg Yellow; break }
      Start-Sleep 10
    }
  }
}
$key = ''

# The drivers this model needed before (copied from the pen drive's library):
# Auto Check's maker step installs from here, then deletes it.
if (Test-Path (Join-Path $S 'driverlib')) {
  Remove-Item 'C:\DBDrivers' -Recurse -Force -ErrorAction SilentlyContinue
  Move-Item (Join-Path $S 'driverlib') 'C:\DBDrivers' -Force
}

# After a restart, rejoin this same Auto Check run by itself (at sign-in). The
# ERP answers a saved or expired run with a script that removes this task.
if ($code) {
  try {
    $act = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -ExecutionPolicy Bypass -NoExit -Command "irm ' + $Base + '/q/' + $code + ' | iex"')
    $trg = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
    $trg.Delay = 'PT30S'
    $prn = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Highest
    Register-ScheduledTask -TaskName 'DB Auto Check' -Action $act -Trigger $trg -Principal $prn -Force | Out-Null
  } catch {}
}

# 6. Nothing from the pen drive stays on this laptop.
Set-Location C:\
Remove-Item $S -Recurse -Force -ErrorAction SilentlyContinue

# 7. A desktop shortcut to reconnect Auto Check after a restart (runs as admin).
try {
  $line = 'irm ' + $Base + '/q/go | iex'
  if ($code) { $line = 'irm ' + $Base + '/q/' + $code + ' | iex' }
  $lnk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'DB Auto Check.lnk'
  $sh = New-Object -ComObject WScript.Shell
  $sc = $sh.CreateShortcut($lnk)
  $sc.TargetPath = 'powershell.exe'
  $sc.Arguments = '-NoProfile -ExecutionPolicy Bypass -NoExit -Command "' + $line + '"'
  $sc.Save()
  $bytes = [IO.File]::ReadAllBytes($lnk)
  $bytes[0x15] = $bytes[0x15] -bor 0x20
  [IO.File]::WriteAllBytes($lnk, $bytes)
} catch {}

if (-not $code) {
  Say ''
  Say 'Could not start Auto Check by itself. Start it on the ERP and type the code here:' Yellow
  $agent = Invoke-RestMethod -Uri ($Base + '/q/go') -UseBasicParsing
  Invoke-Expression $agent
  return
}
Say ('Auto Check ' + $code + ' started - it shows in the ERP under Auto Check (from pen drive).') Green
$agent = Invoke-RestMethod -Uri ($Base + '/q/' + $code) -UseBasicParsing
Invoke-Expression $agent
`

const safe = (base: string) => base.replace(/['"%^&|<>]/g, '')

export function buildFirstLogonScript(base: string): string {
  return FIRSTLOGON.replace('__BASE__', safe(base)).replace(/\r?\n/g, '\r\n')
}
