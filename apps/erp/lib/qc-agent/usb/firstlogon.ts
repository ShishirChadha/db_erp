// firstlogon.ps1 -- the first time Windows (installed from the DB pen drive)
// signs in as DB, unattend.xml starts this from C:\DBSetup.
//
// Chrome first, then Microsoft 365, ALWAYS (owner, 2026-12-21). It asks one
// thing: "Auto Check" or "Only Chrome + Microsoft 365" (a repair or an
// already-tested laptop), with "also drivers" (ticked) and "also Windows
// updates" (unticked, 30-60 minutes); Auto Check starts by itself after 60
// seconds. Without Auto Check it waits for Microsoft 365 and says whether it
// installed (one more try from Microsoft if not); with Auto Check, Auto Check
// itself installs it when it is missing (lib/qc-agent/script.ts).
//
// NOTHING OF OURS STAYS ON THE LAPTOP (owner: company contracts -- data
// security). Removed here or, for an Auto Check laptop, when the run is saved
// (lib/qc-agent/cleanup.ts):
//   - the pen drive's key (read into memory, file deleted at once)
//   - C:\Windows\Panther\unattend.xml (Windows keeps a copy with our setup
//     commands and the DB password in it)
//   - C:\DBSetup (this script, installers, Wi-Fi file), C:\DBDrivers,
//     C:\ProgramData\DBOfficeSetup (deleted when the Office install ends)
//   - automatic sign-in and the password Windows stored in the registry for it
//     (the DB account itself stays, password 1234)
//   - Auto Check laptops: the rejoin task and desktop shortcut, on Save
// What stays by design: the DB account, the shop Wi-Fi profile (owner), and the
// self-removing Chrome-default policy until the next sign-in.
//
// SELF-UPDATING (2026-12-15): when the ERP can be reached it runs the ERP's
// newest copy of this script instead of the stick's (DB_FL_LATEST stops a loop),
// so sticks made from now on never go stale. Sticks made before this need one
// last "Update a pen drive".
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
function NoAutoSignIn {
  $wl = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
  if ("$((Get-ItemProperty $wl -ErrorAction SilentlyContinue).DefaultUserName)" -eq 'DB') {
    Set-ItemProperty $wl -Name AutoAdminLogon -Value '0' -ErrorAction SilentlyContinue
    Remove-ItemProperty $wl -Name DefaultPassword -ErrorAction SilentlyContinue
    Remove-ItemProperty $wl -Name AutoLogonCount -ErrorAction SilentlyContinue
  }
}

function OffInstalled {
  foreach ($pf in @($env:ProgramFiles, [Environment]::GetEnvironmentVariable('ProgramFiles(x86)'))) { foreach ($ex in @('WINWORD.EXE', 'EXCEL.EXE', 'POWERPNT.EXE', 'OUTLOOK.EXE')) { if ($pf -and (Test-Path (Join-Path $pf ('Microsoft Office\root\Office16\' + $ex)))) { return $true } } }
  return $false
}
function OffBusy {
  foreach ($pr in @(Get-Process -Name setup -ErrorAction SilentlyContinue)) { if ("$($pr.Path)" -like '*DBOffice*') { return $true } }
  return $false
}

# DB-FIRSTLOGON-V1
# The stick's copy of this script is from the day the stick was made. When the
# ERP can be reached (LAN, or the shop Wi-Fi from the stick), run the ERP's
# newest version instead (owner, 2026-12-15) -- so a change here reaches every
# pen drive without re-making it. Offline: this copy carries on as before.
if (-not $env:DB_FL_LATEST) {
  $env:DB_FL_LATEST = '1'
  $wifi0 = Join-Path $S 'wifi.xml'
  if (Test-Path $wifi0) {
    try { $n0 = ([xml](Get-Content $wifi0 -Raw)).WLANProfile.name; netsh wlan add profile ('filename=' + $wifi0) user=all | Out-Null; netsh wlan connect ('name=' + $n0) | Out-Null } catch {}
  }
  Say 'Checking the ERP for the newest setup steps...' DarkGray
  $latest = $null
  for ($i = 0; $i -lt 4 -and -not $latest; $i++) {
    try { $latest = '' + (Invoke-WebRequest -Uri ($Base + '/q/usb-files/firstlogon.ps1') -UseBasicParsing -TimeoutSec 8).Content } catch { $latest = $null; Start-Sleep 3 }
  }
  if ($latest -and $latest.Contains('# DB-FIRSTLOGON-V1')) {
    & ([scriptblock]::Create($latest))
    return
  }
}

Say ''
Say 'DB pen drive - finishing this laptop. Leave this window open.' Cyan
Say ''

# The key goes into memory at once and its file is deleted, whatever happens next.
$key = ''
$kf = Join-Path $S 'key.txt'
if (Test-Path $kf) { $key = ('' + (Get-Content $kf -TotalCount 1)).Trim().ToUpper(); Remove-Item $kf -Force -ErrorAction SilentlyContinue }
# Windows keeps a copy of the setup answers (our commands, the DB password).
foreach ($u in @('C:\Windows\Panther\unattend.xml', 'C:\Windows\Panther\Unattend\unattend.xml', 'C:\Windows\Panther\Unattend\Unattend.xml')) { Remove-Item $u -Force -ErrorAction SilentlyContinue }

# No automatic drive encryption: with a local account its recovery key is saved
# nowhere (unattend.xml blocks it too; this catches one that started anyway).
reg add 'HKLM\SYSTEM\CurrentControlSet\Control\BitLocker' /v PreventDeviceEncryption /t REG_DWORD /d 1 /f | Out-Null
try { $bl = Get-BitLockerVolume -MountPoint 'C:' -ErrorAction Stop; if ("$($bl.VolumeStatus)" -ne 'FullyDecrypted') { Disable-BitLocker -MountPoint 'C:' | Out-Null } } catch {}

# ---------------- the choice ----------------
# (owner, 2026-12-21) Chrome first, then Microsoft 365 -- always. The only
# question is what comes after: Auto Check, or nothing more (a repair or an
# already-tested laptop). Drivers / Windows updates are two ticks below.
$msi = Join-Path $S 'chrome.msi'
$hasChrome = Test-Path $msi
$hasOffice = (Test-Path (Join-Path $S 'office\setup.exe')) -and (Test-Path (Join-Path $S 'office\office.xml'))
$offName = 'Microsoft 365'
$offKind = 'home'
try { if ((Get-Content (Join-Path $S 'office\office.xml') -Raw) -match 'O365BusinessRetail') { $offKind = 'business'; $offName = 'Microsoft 365 Apps for business' } else { $offName = 'Microsoft 365 (home)' } } catch {}
$wantOffice = $true; $wantChrome = $true; $wantUpdates = $false; $wantDrivers = $true; $wantAC = [bool]$key
try {
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing
  $form = New-Object System.Windows.Forms.Form
  $form.Text = 'DB setup'; $form.Width = 580; $form.Height = 380; $form.StartPosition = 'CenterScreen'
  $form.TopMost = $true; $form.ControlBox = $false; $form.FormBorderStyle = 'FixedDialog'
  $form.Font = New-Object System.Drawing.Font('Segoe UI', 10)
  $lbl = New-Object System.Windows.Forms.Label
  $lbl.Text = 'Windows is installed. Google Chrome, then ' + $offName + ' (not activated - the customer signs in) go on first. Then:'
  $lbl.SetBounds(20, 12, 530, 44); $form.Controls.Add($lbl)
  $bAc = New-Object System.Windows.Forms.Button; $bAc.SetBounds(30, 62, 510, 44)
  $bAc.Text = 'Auto Check  (QC + stock entry)'
  $bAc.DialogResult = [System.Windows.Forms.DialogResult]::Yes; $form.Controls.Add($bAc)
  if (-not $key) { $bAc.Enabled = $false; $bAc.Text = 'Auto Check  (this pen drive has no key - make it again in the ERP)' }
  $bOnly = New-Object System.Windows.Forms.Button; $bOnly.SetBounds(30, 114, 510, 44)
  $bOnly.Text = 'Only Chrome + ' + $offName + '  (repair / already tested)'
  $bOnly.DialogResult = [System.Windows.Forms.DialogResult]::No; $form.Controls.Add($bOnly)
  function Box($text, $y, $on) { $b = New-Object System.Windows.Forms.CheckBox; $b.Text = $text; $b.SetBounds(30, $y, 510, 28); $b.Checked = $on; $form.Controls.Add($b); return $b }
  $cDrv = Box 'Also drivers (Windows Update + HP / Lenovo / Dell)' 172 $true
  $cUpd = Box 'Also Windows updates (30-60 minutes more)' 204 $false
  $cnt = New-Object System.Windows.Forms.Label; $cnt.SetBounds(20, 250, 530, 25); $form.Controls.Add($cnt)
  $script:dflt = $(if ($key) { [System.Windows.Forms.DialogResult]::Yes } else { [System.Windows.Forms.DialogResult]::No })
  $script:what = $(if ($key) { 'Auto Check' } else { 'Chrome + ' + $offName })
  if ($key) { $form.AcceptButton = $bAc } else { $form.AcceptButton = $bOnly }
  $script:left = 60
  $tm = New-Object System.Windows.Forms.Timer; $tm.Interval = 1000
  $tm.Add_Tick({ $script:left--; $cnt.Text = $script:what + ' starts by itself in ' + $script:left + ' seconds.'; if ($script:left -le 0) { $tm.Stop(); $form.DialogResult = $script:dflt; $form.Close() } })
  foreach ($b in @($cDrv, $cUpd)) { $b.Add_Click({ $tm.Stop(); $cnt.Text = 'Now press Auto Check or Only Chrome + Microsoft 365.' }) }
  $cnt.Text = $script:what + ' starts by itself in 60 seconds.'
  $tm.Start()
  $res = $form.ShowDialog()
  $tm.Stop()
  $wantAC = ($res -eq [System.Windows.Forms.DialogResult]::Yes) -and [bool]$key
  $wantDrivers = $cDrv.Checked; $wantUpdates = $cUpd.Checked
} catch {}
if (-not $wantAC) { $key = '' }
$list = @('Chrome', $offName); if ($wantUpdates) { $list += 'Windows updates' }; if ($wantDrivers -or $wantAC) { $list += 'drivers' }; if ($wantAC) { $list += 'Auto Check' }
Say ('Doing: ' + ($list -join ', ')) Cyan

# ---------------- Chrome (first) ----------------
if ($wantChrome -and $hasChrome) {
  Say 'Installing Google Chrome...'
  Start-Process msiexec.exe -ArgumentList @('/i', ('"' + $msi + '"'), '/qn', '/norestart') -Wait
  # Default browser: Windows applies this policy at the next sign-in; a one-time
  # task removes the policy (and itself) 10 minutes after a sign-in, so the
  # customer can still choose another browser.
  $assoc = Join-Path $S 'chrome-assoc.xml'
  if (Test-Path $assoc) {
    $keep = 'C:\Windows\System32\DBDefaultApps.xml'
    Copy-Item $assoc $keep -Force
    reg add 'HKLM\SOFTWARE\Policies\Microsoft\Windows\System' /v DefaultAssociationsConfiguration /t REG_SZ /d $keep /f | Out-Null
    $cmd = 'cmd /c reg delete HKLM\SOFTWARE\Policies\Microsoft\Windows\System /v DefaultAssociationsConfiguration /f & del /f /q ' + $keep + ' & schtasks /Delete /TN DBDefaultBrowserDone /F'
    schtasks /Create /TN DBDefaultBrowserDone /SC ONLOGON /DELAY 0010:00 /RU SYSTEM /RL HIGHEST /TR $cmd /F | Out-Null
  }
}

# ---------------- internet (only if something needs it) ----------------
$wifi = Join-Path $S 'wifi.xml'
if (Test-Path $wifi) {
  try {
    $name = ([xml](Get-Content $wifi -Raw)).WLANProfile.name
    netsh wlan add profile ('filename=' + $wifi) user=all | Out-Null
    netsh wlan connect ('name=' + $name) | Out-Null
  } catch {}
}
if ($wantOffice -or $wantUpdates -or $wantDrivers -or $wantAC) {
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
}

# ---------------- Microsoft 365 (background; its folder deletes itself after) ----------------
if ($wantOffice -and $hasOffice) {
  $ofs = 'C:\ProgramData\DBOfficeSetup'
  New-Item -ItemType Directory -Force -Path $ofs | Out-Null
  Copy-Item (Join-Path $S 'office\*') $ofs -Force
  Say 'Installing Microsoft 365 in the background (10-20 minutes, downloads from Microsoft)...'
  $cmd = '"' + $ofs + '\setup.exe" /configure office.xml & cd /d C:\ & rd /s /q "' + $ofs + '"'
  Start-Process cmd.exe -ArgumentList @('/c', $cmd) -WorkingDirectory $ofs -WindowStyle Hidden
}

# The drivers this model needed before (copied from the pen drive's library).
if (($wantDrivers -or $wantAC) -and (Test-Path (Join-Path $S 'driverlib'))) {
  Remove-Item 'C:\DBDrivers' -Recurse -Force -ErrorAction SilentlyContinue
  Move-Item (Join-Path $S 'driverlib') 'C:\DBDrivers' -Force
}

# Windows updates before Auto Check (so its "Windows up to date" check passes);
# without Auto Check they run with the drivers further down.
if ($wantUpdates -and $wantAC -and $key) {
  try { $wuS = Invoke-RestMethod -Uri ($Base + '/q/drivers?drivers=0&updates=1') -UseBasicParsing; Invoke-Expression $wuS } catch { Say 'Could not get the Windows Update step - run Windows Update by hand.' Yellow }
  $wantUpdates = $false
}

# ---------------- Auto Check ----------------
$code = ''
if ($wantAC -and $key) {
  $sn = ''; $mf = ''; $md = ''; $macs = ''
  try { $macs = (@(Get-NetAdapter -Physical -ErrorAction Stop | Where-Object { "$($_.InterfaceDescription)" -notmatch 'USB|Bluetooth|Virtual' } | ForEach-Object { $m = "$($_.PermanentAddress)"; if (-not $m) { $m = "$($_.MacAddress)" }; $m }) -join ',') } catch {}
  try { $sn = '' + (Get-CimInstance Win32_BIOS).SerialNumber } catch {}
  try { $cs = Get-CimInstance Win32_ComputerSystem; $mf = '' + $cs.Manufacturer; $md = '' + $cs.Model } catch {}
  $body = @{ key = $key; purpose = 'entry'; serial = $sn.Trim(); manufacturer = $mf.Trim(); model = $md.Trim(); complaints = ''; macs = $macs } | ConvertTo-Json -Compress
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
$body = $null

# Nothing from the pen drive stays in C:\DBSetup.
Set-Location C:\
Remove-Item $S -Recurse -Force -ErrorAction SilentlyContinue

if ($code) {
  # After a restart, rejoin this same run by itself. Saving the run in the ERP
  # removes this task, the shortcut and every other Auto Check file.
  try {
    $act = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -ExecutionPolicy Bypass -NoExit -Command "irm ' + $Base + '/q/' + $code + ' | iex"')
    $trg = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
    $trg.Delay = 'PT30S'
    $prn = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Highest
    Register-ScheduledTask -TaskName 'DB Auto Check' -Action $act -Trigger $trg -Principal $prn -Force | Out-Null
  } catch {}
  try {
    $lnk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'DB Auto Check.lnk'
    $sh = New-Object -ComObject WScript.Shell
    $sc = $sh.CreateShortcut($lnk)
    $sc.TargetPath = 'powershell.exe'
    $sc.Arguments = '-NoProfile -ExecutionPolicy Bypass -NoExit -Command "irm ' + $Base + '/q/' + $code + ' | iex"'
    $sc.Save()
    $bytes = [IO.File]::ReadAllBytes($lnk)
    $bytes[0x15] = $bytes[0x15] -bor 0x20
    [IO.File]::WriteAllBytes($lnk, $bytes)
  } catch {}
  Say ('Auto Check ' + $code + ' started - it shows in the ERP under Auto Check (from pen drive).') Green
  $agent = Invoke-RestMethod -Uri ($Base + '/q/' + $code) -UseBasicParsing
  Invoke-Expression $agent
  return
}
if ($wantAC) { Say 'Could not start Auto Check by itself. Start it later from the ERP with the usual line.' Yellow }

# ---------------- drivers / Windows updates (no Auto Check) ----------------
if ($wantDrivers -or $wantUpdates) {
  if ($wantDrivers) { Say 'Installing drivers from Windows Update and the maker (can take 10-30 minutes)...' }
  $q = '?drivers=' + $(if ($wantDrivers) { '1' } else { '0' }) + '&updates=' + $(if ($wantUpdates) { '1' } else { '0' })
  try { $drv = Invoke-RestMethod -Uri ($Base + '/q/drivers' + $q) -UseBasicParsing; Invoke-Expression $drv } catch { Say 'Could not get the driver step - run Windows Update by hand.' Yellow }
}
# Microsoft 365: nothing else watches it on this path, so wait for it and say
# whether it really installed; one more try straight from Microsoft if not.
if ($wantOffice) {
  if (OffBusy) { Say ('Waiting for ' + $offName + ' to finish installing (up to 40 minutes)...') }
  $t0 = Get-Date
  while ((OffBusy) -and ((Get-Date) - $t0).TotalMinutes -lt 40) { Start-Sleep 10 }
  if (-not (OffInstalled) -and -not (OffBusy)) {
    Say ('Installing ' + $offName + ' straight from Microsoft (10-20 minutes)...')
    $ofs = 'C:\ProgramData\DBOfficeSetup'
    try {
      New-Item -ItemType Directory -Force -Path $ofs | Out-Null
      Invoke-WebRequest -Uri 'https://officecdn.microsoft.com/pr/wsus/setup.exe' -OutFile (Join-Path $ofs 'setup.exe') -UseBasicParsing
      Invoke-WebRequest -Uri ($Base + '/q/usb-files/office.xml?kind=' + $offKind) -OutFile (Join-Path $ofs 'office.xml') -UseBasicParsing
      Start-Process (Join-Path $ofs 'setup.exe') -ArgumentList @('/configure', 'office.xml') -WorkingDirectory $ofs -Wait -WindowStyle Hidden
    } catch {}
    Set-Location C:\
    Remove-Item $ofs -Recurse -Force -ErrorAction SilentlyContinue
  }
  if (OffInstalled) { Say ($offName + ' installed.') Green } else { Say ($offName + ' did not install (internet?). Run Auto Check on this laptop - it installs it by itself.') Yellow }
}
Remove-Item 'C:\DBDrivers' -Recurse -Force -ErrorAction SilentlyContinue
NoAutoSignIn
Say ''
Say 'This laptop is ready (restart it if it said so above). You can close this window.' Green
`

const safe = (base: string) => base.replace(/['"%^&|<>]/g, '')

export function buildFirstLogonScript(base: string): string {
  return FIRSTLOGON.replace('__BASE__', safe(base)).replace(/\r?\n/g, '\r\n')
}
