import { FEATURES } from './troubleshoot-features'
import { usefulCommandsText } from './commands'

// The fixed Windows line, the same for every laptop:
//   irm https://erp.digitalbluez.com/q/go | iex     (in an Admin PowerShell)
//     --> runs  GET /q/go  (this GO script)
//     --> asks for the 6-letter code from the engineer's phone, checks it
//         with  GET /q/<code>?check=1  and re-asks on a typo
//     --> runs the normal Auto Check script for that code (GET /q/<code>).
//
// A shop pen drive (2026-12-03): if any drive but Windows' own has
// \db\key.txt, no code is asked for. A menu offers 1 QC for stock entry,
// 2 just check (no entry), 3 troubleshoot (pick the problems here), 4 restart
// into the pen drive, 5 set up without Auto Check (Office / Chrome / Windows
// updates / drivers, nothing goes into the ERP), and the key starts the run itself via POST /q/usb/start. The key is only READ from the
// stick -- nothing on the stick is ever executed, and it is never copied to
// the laptop. See lib/qc-agent/usb-keys.ts.
//
// (A double-click .cmd launcher on a pen drive was tried and removed
// 2026-11-30: Windows Defender blocks a file that elevates itself and runs
// downloaded PowerShell, which is exactly what it was.) Same rules as script.ts: Windows PowerShell 5.1, ASCII, no
// backticks, no dollar-brace.

const GO_SCRIPT = String.raw`
& {
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}
$Base = '__BASE__'
try { $host.UI.RawUI.WindowTitle = 'DB Auto Check' } catch {}
$isAdmin = $false
try { $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) } catch {}
Write-Host ''
Write-Host '  DB Auto Check' -ForegroundColor Cyan
if (-not $isAdmin) { Write-Host '  (Not running as admin - some checks will be skipped. Use Terminal (Admin) / PowerShell (Admin).)' -ForegroundColor Yellow }
Write-Host ''
$c = ''

$usbKey = $null
$usbRoot = ''
try {
  foreach ($d in [IO.DriveInfo]::GetDrives()) {
    if (-not $d.IsReady) { continue }
    if ($d.Name.TrimEnd('\') -eq $env:SystemDrive) { continue }
    $f = Join-Path $d.RootDirectory.FullName 'db\key.txt'
    if (Test-Path -LiteralPath $f) {
      $t = ('' + (Get-Content -LiteralPath $f -TotalCount 1)).Trim().ToUpper()
      if ($t -match '^DBK-[A-Z2-9]{32}$') { $usbKey = $t; $usbRoot = $d.RootDirectory.FullName; break }
    }
  }
} catch {}

if ($usbKey) {
  $features = @(__FEATURES__)
  Write-Host '  Shop pen drive found - no code needed.' -ForegroundColor Green
  Write-Host ''
  Write-Host '    1  QC for stock entry'
  Write-Host '    2  Just check this laptop (no stock entry, nothing installed)'
  Write-Host '    3  Troubleshoot a problem (it fixes what it safely can by itself)'
  $canBoot = Test-Path -LiteralPath (Join-Path $usbRoot 'efi\boot\bootx64.efi')
  if ($canBoot) { Write-Host '    4  Restart from this pen drive (to install Windows fresh)' }
  Write-Host '    5  Set up this laptop without Auto Check (pick: Microsoft 365, Chrome, Windows updates, drivers)'
  Write-Host '    0  Use a 6-letter code from the ERP instead'
  Write-Host ''
  $purpose = $null
  while ($null -eq $purpose) {
    $a = ('' + (Read-Host '  Choose a number')).Trim()
    if ($a -eq '1') { $purpose = 'entry' } elseif ($a -eq '2') { $purpose = 'check' } elseif ($a -eq '3') { $purpose = 'troubleshoot' } elseif ($a -eq '4' -and $canBoot) { $purpose = 'boot' } elseif ($a -eq '5') { $purpose = 'setup' } elseif ($a -eq '0') { $purpose = '' }
  }
  # Option 5 (2026-12-13): get a laptop ready WITHOUT Auto Check -- a repair, or
  # one already tested. Pick any of Microsoft 365 (not activated), Chrome,
  # Windows updates, drivers. Nothing goes into the ERP; nothing of ours stays
  # (installers are deleted after).
  if ($purpose -eq 'setup') {
    if (-not $isAdmin) { Write-Host '  Needs Terminal (Admin) / PowerShell (Admin). Open it as Admin and run the line again.' -ForegroundColor Red; return }
    $ProgressPreference = 'SilentlyContinue'
    Write-Host ''
    Write-Host '  What should this laptop get? (no Auto Check, nothing goes into the ERP)' -ForegroundColor Cyan
    Write-Host '    1  Microsoft 365 (not activated - the customer signs in)'
    Write-Host '    2  Google Chrome'
    Write-Host '    3  Windows updates (can take 30-60 minutes)'
    Write-Host '    4  Drivers (Windows Update + HP / Lenovo / Dell, never BIOS)'
    Write-Host ''
    $a = '' + (Read-Host '  Type the numbers, e.g.  1 2 3  (just Enter = all four)')
    $pick = @([regex]::Matches($a, '[1-4]') | ForEach-Object { $_.Value })
    if (-not $a.Trim()) { $pick = @('1', '2', '3', '4') }
    if (-not $pick.Count) { Write-Host '  Nothing chosen.'; return }
    $wOff = $pick -contains '1'; $wChr = $pick -contains '2'; $wUpd = $pick -contains '3'; $wDrv = $pick -contains '4'
    $names = @(); if ($wOff) { $names += 'Microsoft 365' }; if ($wChr) { $names += 'Chrome' }; if ($wUpd) { $names += 'Windows updates' }; if ($wDrv) { $names += 'drivers' }
    Write-Host ('  Doing: ' + ($names -join ', ') + '. Keep this window open, the laptop online and on the charger.') -ForegroundColor Cyan
    Write-Host ''
    if ($wChr) {
      $haveChrome = $false
      foreach ($cr in @($env:ProgramFiles, [Environment]::GetEnvironmentVariable('ProgramFiles(x86)'), $env:LOCALAPPDATA)) { if ($cr -and (Test-Path (Join-Path $cr 'Google\Chrome\Application\chrome.exe'))) { $haveChrome = $true } }
      if ($haveChrome) { Write-Host '  Google Chrome: already installed.' -ForegroundColor Green }
      else {
        Write-Host '  Installing Google Chrome (1-3 minutes)...'
        $msiName = 'googlechromestandaloneenterprise64.msi'
        if (-not [Environment]::Is64BitOperatingSystem) { $msiName = 'googlechromestandaloneenterprise.msi' }
        $cm = Join-Path $env:TEMP 'dbchrome-setup.msi'
        $src = Join-Path $usbRoot 'db\chrome.msi'
        $chromeOk = $false
        try {
          if ([Environment]::Is64BitOperatingSystem -and (Test-Path -LiteralPath $src)) { Copy-Item -LiteralPath $src $cm -Force }
          else { Invoke-WebRequest -Uri ('https://dl.google.com/dl/chrome/install/' + $msiName) -OutFile $cm -UseBasicParsing -ErrorAction Stop }
          $sig = Get-AuthenticodeSignature -FilePath $cm
          if ("$($sig.Status)" -eq 'Valid' -and "$($sig.SignerCertificate.Subject)" -match 'Google') {
            $mp = Start-Process -FilePath 'msiexec.exe' -ArgumentList ('/i "' + $cm + '" /qn /norestart') -Wait -PassThru
            $chromeOk = ($mp.ExitCode -eq 0 -or $mp.ExitCode -eq 3010 -or $mp.ExitCode -eq 1638)
          } else { Write-Host '  The Chrome installer is not signed by Google, so it was not installed.' -ForegroundColor Yellow }
        } catch {}
        Remove-Item $cm -Force -ErrorAction SilentlyContinue
        if ($chromeOk) { Write-Host '  Google Chrome installed.' -ForegroundColor Green } else { Write-Host '  Could not install Chrome (no internet?).' -ForegroundColor Yellow }
      }
    }
    # Microsoft 365 installs in the background while Windows Update runs.
    $od = 'C:\ProgramData\DBOfficeSetup'
    $offP = $null
    if ($wOff) {
      New-Item -ItemType Directory -Force -Path $od | Out-Null
      $src = Join-Path $usbRoot 'db\office'
      try {
        if (Test-Path (Join-Path $src 'office.xml')) { Copy-Item (Join-Path $src 'office.xml') $od -Force } else { Invoke-WebRequest -Uri ($Base + '/q/usb-files/office.xml?kind=home') -OutFile (Join-Path $od 'office.xml') -UseBasicParsing }
        if (Test-Path (Join-Path $src 'setup.exe')) { Copy-Item (Join-Path $src 'setup.exe') $od -Force } else { Invoke-WebRequest -Uri 'https://officecdn.microsoft.com/pr/wsus/setup.exe' -OutFile (Join-Path $od 'setup.exe') -UseBasicParsing }
        Write-Host '  Microsoft 365 is installing in the background (10-20 minutes, downloads from Microsoft)...'
        $offP = Start-Process (Join-Path $od 'setup.exe') -ArgumentList @('/configure', 'office.xml') -WorkingDirectory $od -WindowStyle Hidden -PassThru
      } catch { Write-Host ('  Could not start the Microsoft 365 install: ' + $_.Exception.Message) -ForegroundColor Red }
    }
    if ($wUpd -or $wDrv) {
      $q = '?drivers=' + $(if ($wDrv) { '1' } else { '0' }) + '&updates=' + $(if ($wUpd) { '1' } else { '0' })
      try { $wuS = Invoke-RestMethod -Uri ($Base + '/q/drivers' + $q) -UseBasicParsing; Invoke-Expression $wuS } catch { Write-Host '  Could not get the Windows Update step - run Windows Update by hand.' -ForegroundColor Yellow }
    }
    if ($wOff) {
      if ($offP) { Write-Host '  Waiting for Microsoft 365 to finish...'; $offP.WaitForExit() }
      Set-Location ($env:SystemDrive + '\')
      Remove-Item $od -Recurse -Force -ErrorAction SilentlyContinue
      $done = $false
      foreach ($pf in @($env:ProgramFiles, [Environment]::GetEnvironmentVariable('ProgramFiles(x86)'))) { if ($pf -and (Test-Path (Join-Path $pf 'Microsoft Office\root\Office16\WINWORD.EXE'))) { $done = $true } }
      if ($done) { Write-Host '  Microsoft 365 is installed (Word, Excel, PowerPoint, Outlook). The customer signs in to activate.' -ForegroundColor Green }
      else { Write-Host '  Microsoft 365 did not install. Check the internet and try again; the reason is in the newest .log in C:\Windows\Temp.' -ForegroundColor Yellow }
    }
    Write-Host ''
    Write-Host '  Finished. Restart the laptop if it said so above.' -ForegroundColor Green
    return
  }
  # Option 4: start this laptop from the pen drive ONCE (to install Windows fresh).
  # Windows tells the firmware to use the pen drive for the next start only
  # (bcdedit bootsequence) -- no BIOS setting is changed. If the firmware has no
  # entry for it, Windows' own "Use a device" restart menu is the fallback.
  if ($purpose -eq 'boot') {
    Write-Host ''
    Write-Host '  The laptop restarts now and starts from the pen drive, where you press 1 or 2' -ForegroundColor Yellow
    Write-Host '  to install Windows (that ERASES this laptop). Save anything open first.' -ForegroundColor Yellow
    $a = ('' + (Read-Host '  Type Y to restart now')).Trim().ToUpper()
    if ($a -ne 'Y') { Write-Host '  Not restarted.'; return }
    if (-not $isAdmin) { Write-Host '  Needs Terminal (Admin) / PowerShell (Admin). Open it as Admin and run the line again.' -ForegroundColor Red; return }
    $hint = ''
    try { $hint = '' + (Get-Partition -DriveLetter $usbRoot.Substring(0, 1) | Get-Disk).FriendlyName } catch {}
    $entries = @(); $fid = $null
    foreach ($line in @(bcdedit /enum firmware 2>$null)) {
      if ($line -match '^identifier\s+(\{[0-9a-fA-F-]{36}\})') { $fid = $Matches[1] }
      elseif ($line -match '^description\s+(.+)$' -and $fid) { $entries += [pscustomobject]@{ id = $fid; d = $Matches[1].Trim() }; $fid = $null }
    }
    $pick = $null
    $words = @(($hint -split '[^A-Za-z0-9]+') | Where-Object { $_.Length -ge 4 -and $_ -notmatch '^(USB|Device|Flash|Disk|Drive)$' })
    foreach ($e in $entries) { foreach ($w in $words) { if ($e.d -like ('*' + $w + '*')) { $pick = $e; break } }; if ($pick) { break } }
    if (-not $pick) { $pick = $entries | Where-Object { $_.d -match 'USB' -and $_.d -notmatch 'Network|PXE|IPv4|IPv6|LAN|NIC' } | Select-Object -First 1 }
    if ($pick) {
      bcdedit /set '{fwbootmgr}' bootsequence $pick.id | Out-Null
      if ($LASTEXITCODE -eq 0) {
        Write-Host ('  Next start: "' + $pick.d + '" (once only). Restarting in 5 seconds...') -ForegroundColor Green
        shutdown /r /t 5
        return
      }
    }
    Write-Host '  This laptop does not let Windows choose the pen drive by itself.' -ForegroundColor Yellow
    Write-Host '  It restarts into a blue menu: choose  Use a device  ->  the USB pen drive.' -ForegroundColor Yellow
    shutdown /r /o /t 10
    return
  }
  if ($purpose) {
    $complaints = @()
    if ($purpose -eq 'troubleshoot') {
      Write-Host ''
      Write-Host '  What is wrong? Type the numbers, e.g. 8 or 1,3'
      for ($i = 0; $i -lt $features.Count; $i++) { Write-Host ('    ' + ($i + 1) + '  ' + $features[$i].Split('|')[1]) }
      while ($complaints.Count -eq 0) {
        $a = '' + (Read-Host '  Numbers')
        foreach ($n in ($a -split '[^0-9]+')) {
          if ($n -ne '') { $k = [int]$n; if ($k -ge 1 -and $k -le $features.Count) { $complaints += $features[$k - 1].Split('|')[0] } }
        }
        if ($complaints.Count -eq 0) { Write-Host '  Type at least one number from the list.' -ForegroundColor Yellow }
      }
    }
    $sn = ''; $mf = ''; $md = ''; $macs = ''
    try { $macs = (@(Get-NetAdapter -Physical -ErrorAction Stop | Where-Object { "$($_.InterfaceDescription)" -notmatch 'USB|Bluetooth|Virtual' } | ForEach-Object { $m = "$($_.PermanentAddress)"; if (-not $m) { $m = "$($_.MacAddress)" }; $m }) -join ',') } catch {}
    try { $sn = '' + (Get-CimInstance Win32_BIOS -ErrorAction Stop).SerialNumber } catch { try { $sn = '' + (Get-WmiObject Win32_BIOS).SerialNumber } catch {} }
    try { $cs = Get-CimInstance Win32_ComputerSystem -ErrorAction Stop; $mf = '' + $cs.Manufacturer; $md = '' + $cs.Model } catch { try { $cs = Get-WmiObject Win32_ComputerSystem; $mf = '' + $cs.Manufacturer; $md = '' + $cs.Model } catch {} }
    $body = @{ key = $usbKey; purpose = $purpose; serial = $sn.Trim(); manufacturer = $mf.Trim(); model = $md.Trim(); complaints = ($complaints -join ','); macs = $macs } | ConvertTo-Json -Compress
    while (-not $c) {
      try {
        $r = Invoke-RestMethod -Method Post -Uri ($Base + '/q/usb/start') -ContentType 'application/json' -Body $body -UseBasicParsing -TimeoutSec 30
        $c = '' + $r.code
      } catch {
        $msg = ''
        try { $msg = '' + ($_.ErrorDetails.Message | ConvertFrom-Json).error } catch {}
        if (-not $msg) { $msg = 'Cannot reach the ERP. Check the Wi-Fi / internet.' }
        Write-Host ('  ' + $msg) -ForegroundColor Yellow
        $a = Read-Host '  Press Enter to try again, or type 0 to use a code instead'
        if (('' + $a).Trim() -eq '0') { break }
      }
    }
  }
}

if (-not $c) { Write-Host '  On your phone: New Entry > Auto Check > Start. It shows a 6-letter code.' }
while (-not $c) {
  $typed = Read-Host '  Type the code and press Enter'
  $typed = ("$typed" -replace '[^A-Za-z0-9]', '').ToUpper()
  if ($typed.Length -ne 6) { Write-Host '  The code has 6 letters/numbers. Try again.' -ForegroundColor Yellow; continue }
  $ans = $null
  try { $ans = Invoke-RestMethod -Uri ($Base + '/q/' + $typed + '?check=1') -UseBasicParsing -TimeoutSec 20 }
  catch { Write-Host '  Cannot reach the ERP. Check the Wi-Fi / internet and try again.' -ForegroundColor Yellow; continue }
  $ans = "$ans".Trim()
  if ($ans -eq 'OK') { $c = $typed; break }
  Write-Host ('  ' + $ans) -ForegroundColor Yellow
}
Write-Host ('  Code ' + $c + ' OK - starting.') -ForegroundColor Green
$agent = Invoke-RestMethod -Uri ($Base + '/q/' + $c) -UseBasicParsing
Invoke-Expression $agent
}
`

const crlf = (s: string) => s.replace(/\r?\n/g, '\r\n')
const safe = (base: string) => base.replace(/['"%^&|<>]/g, '')

// The troubleshoot menu, as PowerShell 'key|Label' strings (ASCII only).
const featureList = () => FEATURES.map((f) => `'${f.key}|${f.label.replace(/[^\x20-\x7E]/g, '').replace(/'/g, '')}'`).join(',')

export function buildGoScript(base: string): string {
  return crlf(GO_SCRIPT.replace('__BASE__', safe(base)).replace('__FEATURES__', featureList()))
}

/**
 * "DB Auto Check.cmd" at the root of a shop pen drive: right-click > Run as
 * administrator, and the usual menu opens -- nothing to type. Windows ignores
 * autorun on USB drives, so this is the closest to autostart. Unlike the
 * launcher removed on 2026-11-30 (Defender blocked it) it does NOT elevate
 * itself and does NOT run downloaded code itself: it only starts db\go.ps1 from
 * the pen drive (the same script as the typed /q/go line).
 */
/** "DB Auto Check - copy this line.txt" next to the starter: steps + the line to paste. */
export function buildLineTxt(base: string): string {
  return [
    'DB Auto Check - how to start it on a laptop that has Windows',
    '============================================================',
    '',
    'EASIEST: right-click "DB Auto Check.cmd" (next to this file) and choose',
    '"Run as administrator".',
    '',
    'OR COPY AND PASTE THIS LINE:',
    '1. Press Win + X and choose "Terminal (Admin)" or "Windows PowerShell (Admin)".',
    '   Click Yes.',
    '2. Select the line below, press Ctrl + C, click in the blue window, press',
    '   Ctrl + V (or right-click), then press Enter:',
    '',
    'irm ' + safe(base) + '/q/go | iex',
    '',
    'A menu opens:',
    '  1  QC for stock entry',
    '  2  Just check this laptop (no stock entry, nothing installed)',
    '  3  Troubleshoot a problem (fixes what it safely can by itself)',
    '  4  Restart from this pen drive (install Windows fresh - erases the laptop)',
    '  5  Set up without Auto Check: pick Microsoft 365, Chrome, Windows updates, drivers',
    '  0  Type a 6-letter code from the ERP instead',
    '',
  ].join('\r\n') + usefulCommandsText()
}

export const START_CMD = [
  '@echo off',
  'title DB Auto Check',
  'net session >nul 2>&1',
  'if errorlevel 1 (',
  '  echo.',
  '  echo   Right-click "DB Auto Check" and choose "Run as administrator".',
  '  echo.',
  '  pause',
  '  exit /b',
  ')',
  'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0db\\go.ps1"',
  'echo.',
  'pause',
  '',
].join('\r\n')

