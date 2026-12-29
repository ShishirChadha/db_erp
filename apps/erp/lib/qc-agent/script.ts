import { buildCleanupPs } from './cleanup'

// The PowerShell the laptop being checked runs, via
//   irm https://erp.digitalbluez.com/q/ABC123 | iex
//
// Served by app/q/[code]/route.ts with the ERP's URL, the code and the run's
// options filled in. Written for Windows PowerShell 5.1 (what every Windows
// 10/11 install has): no ternaries, no ?? , no -Parallel. Everything runs
// inside one & { } block so `return` stops the script without closing the
// window, and nothing leaks into the engineer's PowerShell session.
//
// Phases:
//   1. collect hardware facts and lock/repair signals, upload them (~40 s)
//   2. open the /qc-test page in the laptop's browser
//   3. a background job runs RAM test -> heat test -> disk test (~10 min)
//      while a loop reports what's plugged in every 3 s (USB ports, monitor,
//      LAN, charger) and runs the brightness sweep when the page asks.
//
// Must stay ASCII and must not contain a backtick (PowerShell's escape
// character, and this file's template-literal delimiter) or a dollar sign
// followed by a brace.

const SCRIPT = String.raw`
& {
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}

$Base = '__BASE__'
$Code = '__CODE__'
$HeatTest = __HEAT__
$InstallDrivers = __DRIVERS__
$Reconnect = __RECONNECT__
$Decrypt = __DECRYPT__
# Install Google Chrome first when it's missing (our own stock only).
$InstallChrome = __CHROME__
# Then Microsoft 365 when it's missing: 'home' / 'business', or '' = don't.
$OfficeKind = '__OFFICE__'
# 'qc' (our own stock) or 'troubleshoot' (a customer's computer: diagnose first,
# change nothing until the technician presses Fix; no stress tests by default).
$Mode = '__MODE__'
# This script session: an install the ERP handed to an earlier session (one a
# restart cut off) is never handed out again -- no second BIOS flash.
$RunId = [guid]::NewGuid().ToString('N')
$Stress = __STRESS__

function Say($text, $color) { if ($color) { Write-Host $text -ForegroundColor $color } else { Write-Host $text } }
function Q([scriptblock]$b) { try { & $b } catch { $null } }
function N($x) { if ($null -eq $x -or "$x" -eq '') { $null } else { [double]$x } }
# Wi-Fi keeper. Windows Update installing a new Wi-Fi driver can drop the
# connection, and a new driver may come up without the saved network (profiles
# belong to the adapter). The network in use at the start is remembered -- its
# profile held in memory only; the temp file is deleted at once -- and put back
# and reconnected whenever an upload finds no connection.
$script:wifiName = ''
$script:wifiXml = ''
$script:wifiFixAt = [datetime]::MinValue
function Save-Wifi {
  try {
    $wi = (netsh wlan show interfaces) -join [Environment]::NewLine
    $m = [regex]::Match($wi, '(?m)^\s*Profile\s*:\s*(.+?)\s*$')
    if (-not $m.Success) { return }
    $n = $m.Groups[1].Value
    $script:wifiName = $n
    [void](cmd /c ('netsh wlan set profileparameter name="' + $n + '" connectionmode=auto'))
    $dir = Join-Path $env:TEMP ('dbw' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
    [void](cmd /c ('netsh wlan export profile name="' + $n + '" key=clear folder="' + $dir + '"'))
    $f = Get-ChildItem $dir -Filter *.xml -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($f) { $script:wifiXml = [IO.File]::ReadAllText($f.FullName) }
    Remove-Item $dir -Recurse -Force -ErrorAction SilentlyContinue
  } catch {}
}
function Fix-Wifi {
  $n = $script:wifiName
  if (-not $n) { return }
  if (((Get-Date) - $script:wifiFixAt).TotalSeconds -lt 20) { return }
  $script:wifiFixAt = Get-Date
  try {
    $wi = (netsh wlan show interfaces) -join [Environment]::NewLine
    if ($wi -match '(?m)^\s*State\s*:\s*connected') { return }
    Say ('  Wi-Fi dropped - reconnecting to ' + $n + '...') Yellow
    Get-NetAdapter -Physical -ErrorAction SilentlyContinue | Where-Object { "$($_.PhysicalMediaType)" -match '802\.11' -and "$($_.Status)" -eq 'Disabled' } | Enable-NetAdapter -Confirm:$false -ErrorAction SilentlyContinue
    $known = (netsh wlan show profiles) -join [Environment]::NewLine
    if ($script:wifiXml -and $known -notmatch [regex]::Escape($n)) {
      $f = Join-Path $env:TEMP ('dbw' + [guid]::NewGuid().ToString('N') + '.xml')
      [IO.File]::WriteAllText($f, $script:wifiXml)
      [void](cmd /c ('netsh wlan add profile filename="' + $f + '" user=all'))
      Remove-Item $f -Force -ErrorAction SilentlyContinue
    }
    [void](cmd /c ('netsh wlan connect name="' + $n + '"'))
    Start-Sleep -Seconds 6
  } catch {}
}

# Uploads to the ERP. A dropped connection (Wi-Fi reconnecting while Windows
# Update installs a network driver, a router blip) or a server hiccup is
# retried with growing waits (about 2.5 minutes over 8 tries), so a one-off
# upload -- the report, a Check again, a fix result -- is not lost. The live
# loop passes 1 try: it sends again a few seconds later anyway.
function Post($path, $obj, $tries) {
  if (-not $tries) { $tries = 8 }
  # The hardware report carries this machine's clock as it is sent; the ERP
  # compares it with its own (the 'Date & time correct' check).
  if ($obj -is [Collections.IDictionary] -and $obj.Contains('clock') -and $obj.clock -is [Collections.IDictionary]) { $obj.clock.utc = [DateTime]::UtcNow.ToString('o') }
  $json = ConvertTo-Json -InputObject $obj -Depth 8 -Compress
  $bytes = [Text.Encoding]::UTF8.GetBytes($json)
  for ($t = 1; $t -le $tries; $t++) {
    try {
      return (Invoke-RestMethod -Uri ($Base + $path) -Method Post -Body $bytes -ContentType 'application/json; charset=utf-8' -TimeoutSec 30 -UseBasicParsing)
    } catch {
      # 410: the engineer already saved this check (or the code expired) -- stop.
      $status = 0
      try { $status = [int]$_.Exception.Response.StatusCode } catch {}
      if ($status -eq 410) {
        # Saved in the ERP (not just expired): clean up for the customer at the end.
        $saved = $false
        try { $saved = ((New-Object IO.StreamReader($_.Exception.Response.GetResponseStream())).ReadToEnd() -match 'completed') } catch {}
        return [pscustomobject]@{ stop = $true; gone = $true; saved = $saved }
      }
      $msg = $_.Exception.Message
      try { $body = (New-Object IO.StreamReader($_.Exception.Response.GetResponseStream())).ReadToEnd(); if ($body) { $msg = $body } } catch {}
      $network = ($status -eq 0)
      if ($network) { Fix-Wifi }
      $retry = ($network -or $status -ge 500 -or $status -eq 429) -and $t -lt $tries
      if ($retry) {
        $wait = [Math]::Min(5 * $t, 30)
        if ($network) { Say ('  No connection to the ERP (Wi-Fi reconnecting?) - trying again in ' + $wait + ' s...') Yellow }
        else { Say ('  The ERP did not answer (' + $status + ') - trying again in ' + $wait + ' s...') Yellow }
        Start-Sleep -Seconds $wait
        continue
      }
      if ($network -and $tries -eq 1) { Say '  No connection to the ERP right now (Wi-Fi reconnecting?). It keeps trying by itself.' Yellow }
      elseif ($network) { Say ('  Upload problem: no connection to the ERP (' + $msg + '). Check the Wi-Fi; this step will be sent again when you rejoin.') Yellow }
      else { Say ('  Upload problem: ' + $msg) Yellow }
      return $null
    }
  }
  $null
}

Clear-Host
Say '==============================================' Cyan
if ($Mode -eq 'troubleshoot') { Say ('  Digitalbluez - Troubleshoot   code ' + $Code) Cyan } else { Say ('  Digitalbluez ERP - Auto Check   code ' + $Code) Cyan }
Say '==============================================' Cyan
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
# Not on a customer's computer (Troubleshoot changes nothing until Fix).
if ($Mode -ne 'troubleshoot') { Save-Wifi }
# Before an install that may restart the computer by itself (a BIOS update
# does), make sure Windows rejoins this run after the restart. Save removes the
# task, and an expired / closed run's task removes itself on its next start.
function Ensure-Rejoin {
  if ($Mode -eq 'troubleshoot' -or -not $isAdmin) { return }
  try {
    if (Get-ScheduledTask -TaskName 'DB Auto Check' -ErrorAction SilentlyContinue) { return }
    $act = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -ExecutionPolicy Bypass -NoExit -Command "irm ' + $Base + '/q/' + $Code + ' | iex"')
    $trg = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
    $trg.Delay = 'PT30S'
    $prn = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Highest
    Register-ScheduledTask -TaskName 'DB Auto Check' -Action $act -Trigger $trg -Principal $prn -Force | Out-Null
  } catch {}
}
# Troubleshoot: a restart a person asked for in the ERP (Restart button,
# sessions/[id]/restart). First a ONE-TIME sign-in task that removes itself and
# runs this run's line again (the ERP then checks again by itself), then the
# restart. Nothing of ours stays on a customer's computer: the task deletes
# itself on its first start, and running the line again removes a leftover.
function Restart-ForRun {
  if (-not $isAdmin) { Say '  The ERP asked for a restart, but this window is not running as Administrator. Restart by hand, then run the line again.' Yellow; return }
  $back = $false
  try {
    $rj = '-NoProfile -ExecutionPolicy Bypass -NoExit -Command "Unregister-ScheduledTask -TaskName DB-Troubleshoot-Rejoin -Confirm:$false -ErrorAction SilentlyContinue; irm ' + $Base + '/q/' + $Code + ' | iex"'
    $act = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $rj
    $trg = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
    $trg.Delay = 'PT20S'
    $prn = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Highest
    Register-ScheduledTask -TaskName 'DB-Troubleshoot-Rejoin' -Action $act -Trigger $trg -Principal $prn -Force | Out-Null
    $back = [bool](Get-ScheduledTask -TaskName 'DB-Troubleshoot-Rejoin' -ErrorAction SilentlyContinue)
  } catch {}
  if ($back) { Say '  Restarting in 15 seconds (asked from the ERP). After sign-in this run reconnects by itself.' Yellow }
  else { Say '  Restarting in 15 seconds (asked from the ERP). Afterwards run the line again to reconnect.' Yellow }
  Q { & shutdown.exe /r /t 15 /c 'DB Troubleshoot: restarting to finish the repair. It reconnects to the ERP after sign-in.' | Out-Null }
}
# The pen drive's "rejoin after restart" task and desktop shortcut carry the
# code of the run they were made for. When this laptop is now on another run
# (the old one discarded, a new one started), point them at this one -- so a
# BIOS-update restart comes back here, not to a dead code. Only updated when
# they already exist (nothing new is left on the laptop); Save removes both.
if ($Mode -ne 'troubleshoot') {
  try {
    $rj = '-NoProfile -ExecutionPolicy Bypass -NoExit -Command "irm ' + $Base + '/q/' + $Code + ' | iex"'
    $task = Get-ScheduledTask -TaskName 'DB Auto Check' -ErrorAction SilentlyContinue
    if ($task -and ("$($task.Actions[0].Arguments)" -ne $rj)) {
      Set-ScheduledTask -TaskName 'DB Auto Check' -Action (New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $rj) -ErrorAction SilentlyContinue | Out-Null
    }
    $lnk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'DB Auto Check.lnk'
    if (Test-Path $lnk) {
      $sc = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
      if ("$($sc.Arguments)" -ne $rj) { $sc.Arguments = $rj; $sc.Save() }
    }
  } catch {}
}
if ($Mode -eq 'troubleshoot') {
  Say '  Diagnostics only. Nothing on this computer is changed until the technician presses Fix in the ERP.' Green
  # A rejoin task left by an ERP restart (normally it removes itself).
  if ($isAdmin) { Q { Unregister-ScheduledTask -TaskName 'DB-Troubleshoot-Rejoin' -Confirm:$false -ErrorAction SilentlyContinue } }
}
if (-not $isAdmin) {
  Say 'NOT running as administrator.' Yellow
  Say 'Disk wear, BitLocker and security-chip checks will be skipped.' Yellow
  Say 'For a full check: close this, press Win+X, choose Terminal (Admin), and run the line again.' Yellow
  Start-Sleep -Seconds 4
}

# A click inside a classic console window starts "QuickEdit" selection, which
# PAUSES this script until Esc is pressed -- the ERP then shows "not connected".
# Switch QuickEdit off for this window only.
Q {
  Add-Type -ErrorAction Stop -Namespace DbQcCon -Name K -MemberDefinition '[DllImport("kernel32.dll")] public static extern IntPtr GetStdHandle(int h); [DllImport("kernel32.dll")] public static extern bool GetConsoleMode(IntPtr h, out uint m); [DllImport("kernel32.dll")] public static extern bool SetConsoleMode(IntPtr h, uint m);'
  $h = [DbQcCon.K]::GetStdHandle(-10)
  $mode = [uint32]0
  if ([DbQcCon.K]::GetConsoleMode($h, [ref]$mode)) { [void][DbQcCon.K]::SetConsoleMode($h, (($mode -band (-bnot [uint32]0x40)) -bor [uint32]0x80)) }
}

Add-Type -AssemblyName System.Windows.Forms

# Chrome first (owner, 2026-12-10): the test page needs a current browser and a
# fresh Windows only has an old Edge. Our own stock only, never a customer's or a
# vendor's laptop. Google's own installer, signature-checked and deleted after;
# Chrome itself stays, the same as a pen-drive install.
if ($InstallChrome -and -not $Reconnect) {
  $haveChrome = $false
  foreach ($cr in @($env:ProgramFiles, [Environment]::GetEnvironmentVariable('ProgramFiles(x86)'), $env:LOCALAPPDATA)) {
    if ($cr -and (Test-Path (Join-Path $cr 'Google\Chrome\Application\chrome.exe'))) { $haveChrome = $true }
  }
  Say ''
  if ($haveChrome) { Say '  Google Chrome: installed.' Green }
  elseif (-not $isAdmin) { Say '  Google Chrome is not installed, and installing it needs administrator. The test page opens in Edge.' Yellow }
  else {
    Say '  Google Chrome is not installed - installing it first (1-3 minutes)...'
    $msiName = 'googlechromestandaloneenterprise64.msi'
    if (-not [Environment]::Is64BitOperatingSystem) { $msiName = 'googlechromestandaloneenterprise.msi' }
    $msi = Join-Path $env:TEMP ('dbchrome-' + $Code + '.msi')
    $chromeOk = $false
    try {
      Invoke-WebRequest -Uri ('https://dl.google.com/dl/chrome/install/' + $msiName) -OutFile $msi -UseBasicParsing -ErrorAction Stop
      $sig = Get-AuthenticodeSignature -FilePath $msi
      if ("$($sig.Status)" -eq 'Valid' -and "$($sig.SignerCertificate.Subject)" -match 'Google') {
        $mp = Start-Process -FilePath 'msiexec.exe' -ArgumentList ('/i "' + $msi + '" /qn /norestart') -Wait -PassThru
        $chromeOk = ($mp.ExitCode -eq 0 -or $mp.ExitCode -eq 3010 -or $mp.ExitCode -eq 1638)
      } else { Say '  The Chrome download is not signed by Google, so it was not installed.' Yellow }
    } catch {}
    Q { Remove-Item $msi -Force }
    if ($chromeOk) { Say '  Google Chrome installed.' Green }
    else { Say '  Could not install Chrome (no internet?). The test page opens in Edge instead.' Yellow }
  }
}

# Battery straight from the battery driver (IOCTL_BATTERY_QUERY_INFORMATION):
# the way Windows' own battery icon and BatteryInfoView read it, used when the
# powercfg report comes back empty. One line per battery:
#   ok|designed|fullCharged|cycles|capabilities|currentCapacity|name|maker|serial|chemistry
$battCs = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class DbBatt {
  [StructLayout(LayoutKind.Sequential)]
  struct IfData { public int cbSize; public Guid ClassGuid; public int Flags; public IntPtr Reserved; }
  [DllImport("setupapi.dll", SetLastError = true)] static extern IntPtr SetupDiGetClassDevs(ref Guid g, IntPtr e, IntPtr h, int flags);
  [DllImport("setupapi.dll", SetLastError = true)] static extern bool SetupDiEnumDeviceInterfaces(IntPtr set, IntPtr info, ref Guid g, int idx, ref IfData d);
  [DllImport("setupapi.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool SetupDiGetDeviceInterfaceDetail(IntPtr set, ref IfData d, IntPtr detail, int size, out int req, IntPtr info);
  [DllImport("setupapi.dll")] static extern bool SetupDiDestroyDeviceInfoList(IntPtr set);
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr CreateFile(string name, uint access, uint share, IntPtr sa, uint disp, uint flags, IntPtr tpl);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool DeviceIoControl(IntPtr h, uint code, byte[] inBuf, int inSize, byte[] outBuf, int outSize, out int ret, IntPtr ov);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  const uint QUERY_TAG = 0x294040, QUERY_INFO = 0x294044, QUERY_STATUS = 0x29404C;

  static string Str(IntPtr h, uint tag, int level) {
    byte[] q = new byte[12]; BitConverter.GetBytes(tag).CopyTo(q, 0); BitConverter.GetBytes(level).CopyTo(q, 4);
    byte[] o = new byte[512]; int ret;
    if (!DeviceIoControl(h, QUERY_INFO, q, 12, o, 512, out ret, IntPtr.Zero) || ret < 2) return "";
    return Encoding.Unicode.GetString(o, 0, ret).Replace("\0", "").Replace("|", "/").Trim();
  }

  public static string[] Read() {
    List<string> res = new List<string>();
    Guid g = new Guid("72631e54-78a4-11d0-bcf7-00aa00b7b32a");
    IntPtr set = SetupDiGetClassDevs(ref g, IntPtr.Zero, IntPtr.Zero, 0x12);
    if (set == new IntPtr(-1)) { res.Add("error|no battery device list"); return res.ToArray(); }
    try {
      for (int i = 0; i < 8; i++) {
        IfData d = new IfData(); d.cbSize = Marshal.SizeOf(d);
        if (!SetupDiEnumDeviceInterfaces(set, IntPtr.Zero, ref g, i, ref d)) break;
        int req; SetupDiGetDeviceInterfaceDetail(set, ref d, IntPtr.Zero, 0, out req, IntPtr.Zero);
        if (req <= 0) continue;
        IntPtr det = Marshal.AllocHGlobal(req);
        try {
          Marshal.WriteInt32(det, IntPtr.Size == 8 ? 8 : 6);
          if (!SetupDiGetDeviceInterfaceDetail(set, ref d, det, req, out req, IntPtr.Zero)) continue;
          string path = Marshal.PtrToStringUni(new IntPtr(det.ToInt64() + 4));
          IntPtr h = CreateFile(path, 0xC0000000, 3, IntPtr.Zero, 3, 0x80, IntPtr.Zero);
          if (h == new IntPtr(-1)) { res.Add("error|cannot open battery " + Marshal.GetLastWin32Error()); continue; }
          try {
            int ret;
            byte[] tagOut = new byte[4];
            if (!DeviceIoControl(h, QUERY_TAG, new byte[4], 4, tagOut, 4, out ret, IntPtr.Zero)) { res.Add("error|no battery tag " + Marshal.GetLastWin32Error()); continue; }
            uint tag = BitConverter.ToUInt32(tagOut, 0);
            if (tag == 0) { res.Add("error|battery tag 0"); continue; }
            byte[] q = new byte[12]; BitConverter.GetBytes(tag).CopyTo(q, 0);
            byte[] bi = new byte[36];
            if (!DeviceIoControl(h, QUERY_INFO, q, 12, bi, 36, out ret, IntPtr.Zero)) { res.Add("error|battery info " + Marshal.GetLastWin32Error()); continue; }
            uint caps = BitConverter.ToUInt32(bi, 0);
            string chem = Encoding.ASCII.GetString(bi, 8, 4).Replace("\0", "").Trim();
            uint design = BitConverter.ToUInt32(bi, 12), full = BitConverter.ToUInt32(bi, 16), cycles = BitConverter.ToUInt32(bi, 32);
            byte[] ws = new byte[20]; BitConverter.GetBytes(tag).CopyTo(ws, 0);
            byte[] st = new byte[16]; uint cur = 0;
            if (DeviceIoControl(h, QUERY_STATUS, ws, 20, st, 16, out ret, IntPtr.Zero)) cur = BitConverter.ToUInt32(st, 4);
            res.Add(string.Join("|", new string[] { "ok", design.ToString(), full.ToString(), cycles.ToString(), caps.ToString(), cur.ToString(), Str(h, tag, 4), Str(h, tag, 6), Str(h, tag, 8), chem }));
          } finally { CloseHandle(h); }
        } finally { Marshal.FreeHGlobal(det); }
      }
    } finally { SetupDiDestroyDeviceInfoList(set); }
    return res.ToArray();
  }
}
'@

# Microsoft 365 installed / still installing. Top level, not inside Collect:
# the live loop calls these too. Any Office app counts (an "Excel only" install has no Word). Cheap, so the
# live loop asks again every few seconds while Office is still installing.
function OfficeInstalled {
  foreach ($pf in @($env:ProgramFiles, [Environment]::GetEnvironmentVariable('ProgramFiles(x86)'))) {
    foreach ($ex in @('WINWORD.EXE', 'EXCEL.EXE', 'POWERPNT.EXE', 'OUTLOOK.EXE', 'ONENOTE.EXE', 'MSACCESS.EXE', 'MSPUB.EXE')) { if ($pf -and (Test-Path (Join-Path $pf ('Microsoft Office\root\Office16\' + $ex)))) { return $true } }
  }
  return $false
}
function OfficeBusy {
  if ($offJob -and "$($offJob.State)" -eq 'Running') { return $true }
  foreach ($pr in @(Get-Process -Name setup -ErrorAction SilentlyContinue)) { if ("$($pr.Path)" -like '*DBOffice*') { return $true } }
  return $false
}
# Installs Microsoft 365 as a BACKGROUND job (10-20 minutes), so the laptop keeps
# testing and reporting meanwhile; the live loop re-reads when it ends. Office
# Deployment Tool from Microsoft + our settings; its folder is removed after.
$offJobScript = {
  param($b, $kind, $apps)
  $ProgressPreference = 'SilentlyContinue'
  try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}
  $od = 'C:\ProgramData\DBOfficeSetup'
  $msg = 'done'
  # Already there (e.g. installed while the laptop was not reporting): just confirm.
  foreach ($pf in @($env:ProgramFiles, [Environment]::GetEnvironmentVariable('ProgramFiles(x86)'))) { foreach ($ex in @('WINWORD.EXE', 'EXCEL.EXE', 'POWERPNT.EXE', 'OUTLOOK.EXE')) { if ($pf -and (Test-Path (Join-Path $pf ('Microsoft Office\root\Office16\' + $ex)))) { return 'already installed' } } }
  try {
    New-Item -ItemType Directory -Force -Path $od | Out-Null
    Invoke-WebRequest -Uri 'https://officecdn.microsoft.com/pr/wsus/setup.exe' -OutFile (Join-Path $od 'setup.exe') -UseBasicParsing
    $oq = '?kind=' + $kind
    if ($apps) { $oq += '&apps=' + $apps }
    Invoke-WebRequest -Uri ($b + '/q/usb-files/office.xml' + $oq) -OutFile (Join-Path $od 'office.xml') -UseBasicParsing
    $p = Start-Process (Join-Path $od 'setup.exe') -ArgumentList @('/configure', 'office.xml') -WorkingDirectory $od -Wait -PassThru -WindowStyle Hidden
    $msg = 'installer exit code ' + $p.ExitCode
  } catch { $msg = 'failed: ' + $_.Exception.Message }
  Set-Location ($env:SystemDrive + '\')
  Remove-Item $od -Recurse -Force -ErrorAction SilentlyContinue
  $msg
}
# Microsoft 365 second, right after Chrome (owner, 2026-12-21): nobody should
# have to press Check again for it. Only when it's missing and not already
# installing (the pen drive's first sign-in starts it itself) -- our own stock
# only, never a customer's or a vendor's laptop. Also after a restart cut an
# install off (reconnect).
$offJob = $null
if ($OfficeKind -and $isAdmin -and -not (OfficeInstalled) -and -not (OfficeBusy)) {
  Say '  Microsoft 365 is not installed - installing it in the background (10-20 minutes, downloads from Microsoft). The tests carry on meanwhile.'
  $offJob = Start-Job -ScriptBlock $offJobScript -ArgumentList $Base, $OfficeKind, ''
}

$holder = @{}
# Reads every hardware fact into $r. A function so the ERP's "Check again"
# can re-read them later (after Windows is activated, a battery swapped...).
# Output is discarded by the callers; only $holder.r is kept.
function Collect {
$cs    = Q { Get-CimInstance Win32_ComputerSystem }
$csp   = Q { Get-CimInstance Win32_ComputerSystemProduct }
$bios  = Q { Get-CimInstance Win32_BIOS }
$board = Q { Get-CimInstance Win32_BaseBoard }
$encl  = Q { Get-CimInstance Win32_SystemEnclosure }
$osi   = Q { Get-CimInstance Win32_OperatingSystem }
$cv    = Q { Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' }

$r = [ordered]@{ v = 1; is_admin = $isAdmin }
# The clock's own reading is stamped in Post, at the moment it is sent.
$r.clock = [ordered]@{ utc = $null; tz = "$((Q { Get-TimeZone }).Id)" }
$r.system = [ordered]@{
  manufacturer = "$($cs.Manufacturer)".Trim(); model = "$($cs.Model)".Trim(); version = "$($csp.Version)".Trim()
  family = "$($cs.SystemFamily)".Trim(); pc_system_type = [int]$cs.PCSystemType
  chassis_types = @($encl.ChassisTypes | ForEach-Object { [int]$_ }); uuid = "$($csp.UUID)".Trim()
}
$biosDate = $null
if ($bios.ReleaseDate) { $biosDate = ([datetime]$bios.ReleaseDate).ToString('yyyy-MM-dd') }
$r.bios = [ordered]@{ serial = "$($bios.SerialNumber)".Trim(); version = "$($bios.SMBIOSBIOSVersion)".Trim(); release_date = $biosDate; vendor = "$($bios.Manufacturer)".Trim() }
$r.board = [ordered]@{ manufacturer = "$($board.Manufacturer)".Trim(); product = "$($board.Product)".Trim(); serial = "$($board.SerialNumber)".Trim() }
$r.enclosure_serial = "$($encl.SerialNumber)".Trim()

$r.cpu = @(Q { Get-CimInstance Win32_Processor } | ForEach-Object {
  [ordered]@{ name = "$($_.Name)".Trim(); cores = [int]$_.NumberOfCores; threads = [int]$_.NumberOfLogicalProcessors; max_mhz = [int]$_.MaxClockSpeed }
})
$r.memory = @(Q { Get-CimInstance Win32_PhysicalMemory } | ForEach-Object {
  [ordered]@{ slot = "$($_.DeviceLocator)".Trim(); gb = [math]::Round([double]$_.Capacity / 1GB, 1); speed = [int]$_.Speed
    configured_speed = [int]$_.ConfiguredClockSpeed; manufacturer = "$($_.Manufacturer)".Trim(); part_number = "$($_.PartNumber)".Trim() }
})
$slotSum = (@(Q { Get-CimInstance Win32_PhysicalMemoryArray }) | Measure-Object -Property MemoryDevices -Sum).Sum
$r.memory_slots = N $slotSum

$r.disks = @(Q { Get-PhysicalDisk } | ForEach-Object {
  $d = $_
  $rc = $null
  if ($isAdmin) { $rc = Q { $d | Get-StorageReliabilityCounter } }
  [ordered]@{
    name = "$($d.FriendlyName)".Trim(); media_type = "$($d.MediaType)"; bus_type = "$($d.BusType)"
    health = "$($d.HealthStatus)"; operational = "$($d.OperationalStatus)"; size_bytes = [double]$d.Size
    wear = (N $rc.Wear); temperature = (N $rc.Temperature); temperature_max = (N $rc.TemperatureMax)
    read_errors_uncorrected = (N $rc.ReadErrorsUncorrected); write_errors_uncorrected = (N $rc.WriteErrorsUncorrected)
    read_errors_total = (N $rc.ReadErrorsTotal); power_on_hours = (N $rc.PowerOnHours)
    serial = "$($d.SerialNumber)".Trim()
  }
})

# The DB pen drive, when one is plugged in (2026-12-22): how it is made and its
# boot files, plus the BIOS's own boot entries and boot mode -- so a laptop that
# won't start from the stick (a T460 dropping back to its F12 menu) can be
# understood from the ERP. Read only.
$r.boot = [ordered]@{ firmware = "$env:firmware_type"; entries = @(); pendrives = @() }
if ($isAdmin) {
  $r.boot.entries = @(Q { & bcdedit.exe /enum firmware 2>$null } | ForEach-Object { if ("$_" -match '^description\s+(.+)$') { $matches[1].Trim() } } | Select-Object -First 20)
}
foreach ($pv in @(Q { Get-Volume } | Where-Object { $_.FileSystemLabel -eq 'DBPENDRIVE' -and $_.DriveLetter } | Select-Object -First 2)) {
  $pl = '' + $pv.DriveLetter + ':'
  $pp = Q { Get-Partition -DriveLetter $pv.DriveLetter }
  $pd = Q { Get-Disk -Number $pp.DiskNumber }
  $files = [ordered]@{}
  foreach ($bf in @('efi\boot\bootx64.efi', 'bootmgr.efi', 'efi\microsoft\boot\bcd', 'boot\bcd', 'sources\boot.wim')) {
    $bp = Join-Path ($pl + '\') $bf
    $bi = Q { Get-Item $bp -Force -ErrorAction Stop }
    if (-not $bi) { $files[$bf] = $null; continue }
    $bh = $null
    if ($bi.Length -lt 50MB) { $bh = "$((Q { Get-FileHash $bp -Algorithm SHA256 }).Hash)".ToLower() }
    $files[$bf] = [ordered]@{ bytes = [double]$bi.Length; sha256 = $bh }
  }
  $r.boot.pendrives += [ordered]@{
    name = "$($pd.FriendlyName)".Trim(); bus = "$($pd.BusType)"; size_bytes = [double]$pd.Size; style = "$($pd.PartitionStyle)"
    partitions = @(Q { Get-Partition -DiskNumber $pd.Number }).Count
    part_bytes = [double]$pp.Size; part_offset = [double]$pp.Offset; mbr_type = "$($pp.MbrType)"; active = [bool]$pp.IsActive
    fs = "$($pv.FileSystem)"; cluster = (N (Q { Get-CimInstance Win32_Volume | Where-Object { $_.DriveLetter -eq $pl } | Select-Object -First 1 }).BlockSize)
    files = $files
  }
}

# Graphics memory. Win32_VideoController.AdapterRAM is a 32-bit number (wrong
# for 4 GB and up), so the real size comes from the display driver's registry
# key: HardwareInformation.qwMemorySize (QWORD), else .MemorySize.
$vram = @{}
Q { Get-ChildItem 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}' } | ForEach-Object {
  $p = Get-ItemProperty -Path $_.PSPath -ErrorAction SilentlyContinue
  if ($p -and $p.DriverDesc) {
    $q = $p.'HardwareInformation.qwMemorySize'
    if (-not $q) {
      $m = $p.'HardwareInformation.MemorySize'
      if ($m -is [byte[]]) { if ($m.Length -ge 4) { $q = [BitConverter]::ToUInt32($m, 0) } } elseif ($m) { $q = $m }
    }
    if ($q) { $vram["$($p.DriverDesc)".Trim()] = [double]$q }
  }
}
$r.gpus = @(Q { Get-CimInstance Win32_VideoController } | ForEach-Object {
  $gn = "$($_.Name)".Trim()
  [ordered]@{ name = $gn; driver_version = "$($_.DriverVersion)"; status = "$($_.Status)"
    h_res = [int]$_.CurrentHorizontalResolution; v_res = [int]$_.CurrentVerticalResolution
    vram_bytes = $vram[$gn]; adapter_ram = (N $_.AdapterRAM) }
})

function Dec($a) { if (-not $a) { return '' }; ((@($a) | Where-Object { $_ -ne 0 } | ForEach-Object { [char][int]$_ }) -join '').Trim() }
$monIds   = @(Q { Get-CimInstance -Namespace root\wmi -ClassName WmiMonitorID })
$monBasic = @(Q { Get-CimInstance -Namespace root\wmi -ClassName WmiMonitorBasicDisplayParams })
$monConn  = @(Q { Get-CimInstance -Namespace root\wmi -ClassName WmiMonitorConnectionParams })
$r.monitors = @($monIds | ForEach-Object {
  $m = $_
  $b = $monBasic | Where-Object { $_.InstanceName -eq $m.InstanceName } | Select-Object -First 1
  $c = $monConn | Where-Object { $_.InstanceName -eq $m.InstanceName } | Select-Object -First 1
  $tech = -99
  if ($c) { $tech = [int64]$c.VideoOutputTechnology }
  [ordered]@{
    maker_code = (Dec $m.ManufacturerName); product_code = (Dec $m.ProductCodeID); serial = (Dec $m.SerialNumberID)
    name = (Dec $m.UserFriendlyName); year = [int]$m.YearOfManufacture; week = [int]$m.WeekOfManufacture
    width_cm = [int]$b.MaxHorizontalImageSize; height_cm = [int]$b.MaxVerticalImageSize
    internal = (@(6, 11, 13, 2147483648, -2147483648) -contains $tech)
  }
})

$pnp = @(Q { Get-PnpDevice -PresentOnly })
$r.touch = @($pnp | Where-Object { $_.Class -eq 'HIDClass' -and $_.FriendlyName -match 'touch ?screen' }).Count -gt 0
$r.cameras = @($pnp | Where-Object { $_.Class -eq 'Camera' -or $_.Class -eq 'Image' } | ForEach-Object { "$($_.FriendlyName)" })
$r.biometric = @($pnp | Where-Object { $_.Class -eq 'Biometric' } | ForEach-Object { "$($_.FriendlyName)" })
$r.bluetooth = @($pnp | Where-Object { $_.Class -eq 'Bluetooth' -and ($_.InstanceId -like 'USB\*' -or $_.InstanceId -like 'PCI\*' -or $_.InstanceId -like 'UART\*' -or $_.InstanceId -like 'ACPI\*') } |
  ForEach-Object { [ordered]@{ name = "$($_.FriendlyName)"; status = "$($_.Status)" } })

$r.net = @(Q { Get-NetAdapter -Physical } | ForEach-Object {
  $media = 'other'
  if ("$($_.PhysicalMediaType)" -match '802\.11|Wireless') { $media = 'wifi' } elseif ("$($_.PhysicalMediaType)" -match '802\.3') { $media = 'ethernet' }
  # The burned-in address (Wi-Fi may show a random one in MacAddress).
  $mac = "$($_.PermanentAddress)".Trim()
  if (-not $mac) { $mac = "$($_.MacAddress)".Trim() }
  [ordered]@{ name = "$($_.Name)"; description = "$($_.InterfaceDescription)"; status = "$($_.Status)"; media = $media; mac = $mac }
})
$wl = Q { (netsh wlan show networks mode=bssid) -join [Environment]::NewLine }
if ($wl -and $wl -match 'SSID') {
  $r.wifi_networks = ([regex]::Matches($wl, '(?m)^SSID \d+ :')).Count
  $sig = @([regex]::Matches($wl, 'Signal\s*:\s*(\d+)%') | ForEach-Object { [int]$_.Groups[1].Value })
  if ($sig.Count) { $r.wifi_best_signal = ($sig | Measure-Object -Maximum).Maximum }
} elseif (@($r.net | Where-Object { $_.media -eq 'wifi' }).Count) { $r.wifi_networks = 0 }
# Windows 11 (24H2+) lists nearby networks only when Location is on -- an empty
# list then says nothing about the antenna. The network it is connected to is
# proof enough that Wi-Fi works.
if ($wl -match 'location') { $r.wifi_location_blocked = $true; if (-not $r.wifi_networks) { $r.wifi_networks = $null } }
$wi = Q { (netsh wlan show interfaces) -join [Environment]::NewLine }
if ($wi -and $wi -match '(?m)^\s*State\s*:\s*connected') {
  $r.wifi_connected = $true
  $m = [regex]::Match($wi, '(?m)^\s*SSID\s*:\s*(.+)$'); if ($m.Success) { $r.wifi_ssid = $m.Groups[1].Value.Trim() }
  $m2 = [regex]::Match($wi, '(?m)^\s*Signal\s*:\s*(\d+)%'); if ($m2.Success) { $r.wifi_connected_signal = [int]$m2.Groups[1].Value }
}
# Same Windows builds block "show interfaces" too without Location: Windows'
# network profile still says which network the Wi-Fi adapter is on.
if (-not $r.wifi_connected) {
  foreach ($wa in @($r.net | Where-Object { $_.media -eq 'wifi' -and $_.status -eq 'Up' })) {
    $np = Q { Get-NetConnectionProfile -InterfaceAlias $wa.name -ErrorAction Stop | Select-Object -First 1 }
    if ($np -and "$($np.IPv4Connectivity)$($np.IPv6Connectivity)" -match 'Internet|LocalNetwork') { $r.wifi_connected = $true; $r.wifi_ssid = "$($np.Name)" }
  }
}

# Battery: three sources, best first, so one failing (it did on Lenovo T450s
# with Windows 10) doesn't leave the capacity blank:
#   1. powercfg battery report (XML): names, chemistry, cycles per battery
#   2. the battery's own firmware counters through WMI root\wmi (BatteryStaticData,
#      BatteryFullChargedCapacity, BatteryCycleCount) -- what BatteryInfoView and
#      similar tools read
#   3. Win32_Battery's capacity fields (rarely filled, last resort)
# Each battery is kept separately (ThinkPad internal + external).
$r.battery = $null
$wStatic = @(Q { Get-CimInstance -Namespace root\wmi -ClassName BatteryStaticData -ErrorAction Stop })
$wFull = @(Q { Get-CimInstance -Namespace root\wmi -ClassName BatteryFullChargedCapacity -ErrorAction Stop })
$wCycle = @(Q { Get-CimInstance -Namespace root\wmi -ClassName BatteryCycleCount -ErrorAction Stop })
$w32 = @(Q { Get-CimInstance Win32_Battery })
if ($w32.Count -or $wStatic.Count -or $wFull.Count) {
  $units = @()
  $src = ''
  $why = @()

  $xmlPath = Join-Path $env:TEMP ('dbqc_battery_' + $Code + '.xml')
  Q { Remove-Item $xmlPath -Force }
  $pcOut = Q { (& powercfg.exe /batteryreport /xml /output $xmlPath 2>&1 | Out-String).Trim() }
  $bx = $null
  if (Test-Path $xmlPath) { $bx = Q { [xml](Get-Content $xmlPath -Raw -ErrorAction Stop) } }
  if ($bx) {
    foreach ($bt in @($bx.BatteryReport.Batteries.Battery)) {
      if (-not $bt -or [double]"0$($bt.DesignCapacity)" -le 0) { continue }
      $uc = $null
      if ("$($bt.CycleCount)" -ne '') { $uc = [int]$bt.CycleCount }
      $units += [ordered]@{ index = $units.Count + 1; id = "$($bt.Id)".Trim(); manufacturer = "$($bt.Manufacturer)".Trim(); serial = "$($bt.SerialNumber)".Trim()
        chemistry = "$($bt.Chemistry)".Trim(); design_mwh = (N $bt.DesignCapacity); full_mwh = (N $bt.FullChargeCapacity); cycles = $uc }
    }
    if ($units.Count) { $src = 'powercfg' } else { $why += 'powercfg report had no battery capacity' }
  } else {
    $t = "$pcOut"
    if ($t.Length -gt 160) { $t = $t.Substring(0, 160) }
    $why += ('powercfg failed: ' + $t)
  }
  Q { Remove-Item $xmlPath -Force }

  $good = @($units | Where-Object { $_.design_mwh -gt 0 -and $_.full_mwh -gt 0 })
  if (-not $good.Count) {
    if (-not ('DbBatt' -as [type])) { Q { Add-Type -TypeDefinition $battCs -Language CSharp -ErrorAction Stop } }
    $lines = @()
    if ('DbBatt' -as [type]) { $lines = @(Q { [DbBatt]::Read() }) } else { $why += 'battery driver query could not start' }
    $du = @()
    foreach ($ln in $lines) {
      $f = "$ln" -split '[|]'
      if ($f[0] -ne 'ok') { $why += ('battery driver: ' + $f[1]); continue }
      $design = [double]$f[1]; $full = [double]$f[2]
      if ($design -le 0) { $why += 'battery driver: designed capacity 0'; continue }
      $uc = $null
      if ([double]$f[3] -gt 0) { $uc = [int]$f[3] }
      # Capabilities bit 0x40000000: capacities are relative units, not mWh -- the ratio still holds.
      $du += [ordered]@{ index = $du.Count + 1; id = $f[6]; manufacturer = $f[7]; serial = $f[8]; chemistry = $f[9]
        design_mwh = $design; full_mwh = $(if ($full -gt 0) { $full } else { $null }); cycles = $uc; relative = ((([long]$f[4]) -band 0x40000000) -ne 0) }
    }
    if ($du.Count) { $units = $du; $src = 'battery driver' }
  }

  $good = @($units | Where-Object { $_.design_mwh -gt 0 -and $_.full_mwh -gt 0 })
  if (-not $good.Count -and $wStatic.Count) {
    $units = @()
    foreach ($sd in $wStatic) {
      $fc = $wFull | Where-Object { $_.InstanceName -eq $sd.InstanceName } | Select-Object -First 1
      $cc = $wCycle | Where-Object { $_.InstanceName -eq $sd.InstanceName } | Select-Object -First 1
      $design = [double]"0$($sd.DesignedCapacity)"
      if ($design -le 0) { continue }
      $full = $null
      if ($fc) { $full = N $fc.FullChargedCapacity }
      $uc = $null
      if ($cc -and "$($cc.CycleCount)" -ne '') { $uc = [int]$cc.CycleCount }
      $units += [ordered]@{ index = $units.Count + 1; id = "$($sd.DeviceName)".Trim(); manufacturer = "$($sd.ManufactureName)".Trim(); serial = "$($sd.SerialNumber)".Trim()
        chemistry = ''; design_mwh = $design; full_mwh = $full; cycles = $uc }
    }
    if ($units.Count) { $src = 'firmware (WMI)' } else { $why += 'firmware counters empty' }
  }

  $good = @($units | Where-Object { $_.design_mwh -gt 0 -and $_.full_mwh -gt 0 })
  if (-not $good.Count -and $w32.Count) {
    $units = @()
    foreach ($b in $w32) {
      $design = [double]"0$($b.DesignCapacity)"
      if ($design -le 0) { continue }
      $units += [ordered]@{ index = $units.Count + 1; id = "$($b.Name)".Trim(); manufacturer = ''; serial = ''
        chemistry = ''; design_mwh = $design; full_mwh = (N $b.FullChargeCapacity); cycles = $null }
    }
    if ($units.Count) { $src = 'Win32_Battery' } else { $why += 'Win32_Battery has no capacity' }
  }

  $first = $units | Select-Object -First 1
  $design = 0; $full = 0
  foreach ($u in $units) { $design += [double]"0$($u.design_mwh)"; $full += [double]"0$($u.full_mwh)" }
  $r.battery = [ordered]@{
    present = $true; name = "$($first.id)"; manufacturer = "$($first.manufacturer)"; serial = "$($first.serial)"; chemistry = "$($first.chemistry)"
    design_mwh = $(if ($design -gt 0) { $design } else { $null }); full_mwh = $(if ($full -gt 0) { $full } else { $null })
    cycles = $(if ($first) { $first.cycles } else { $null }); units = $units
    source = $src; problems = ($why -join '; ')
  }
}

$installDate = $null
if ($osi.InstallDate) { $installDate = ([datetime]$osi.InstallDate).ToString('yyyy-MM-dd') }
$r.os = [ordered]@{ caption = "$($osi.Caption)".Trim(); version = "$($osi.Version)"; build = "$($osi.BuildNumber)"
  display_version = "$($cv.DisplayVersion)"; edition = "$($cv.EditionID)"; arch = "$($osi.OSArchitecture)"; install_date = $installDate }

$lic = @(Q { Get-CimInstance SoftwareLicensingProduct -Filter "ApplicationID='55c92734-d682-4d71-983e-d6ec3f16059f' AND PartialProductKey IS NOT NULL" })
$licensed = $null
if ($lic.Count) { $licensed = @($lic | Where-Object { $_.LicenseStatus -eq 1 }).Count -gt 0 }
$oemKey = "$((Q { Get-CimInstance SoftwareLicensingService }).OA3xOriginalProductKey)"
$r.activation = [ordered]@{ licensed = $licensed; oem_key_in_bios = ($oemKey.Length -gt 0) }

$ds = Q { (dsregcmd /status) -join [Environment]::NewLine }
$mdm = @(Q { Get-ChildItem 'HKLM:\SOFTWARE\Microsoft\Enrollments' } | Where-Object { (Get-ItemProperty -Path $_.PSPath -ErrorAction SilentlyContinue).ProviderID -eq 'MS DM Server' }).Count
$ap = Q { Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Provisioning\Diagnostics\Autopilot' }
$apTenant = "$($ap.CloudAssignedTenantDomain)"
if (-not $apTenant) { $apTenant = "$($ap.CloudAssignedTenantId)" }
$r.join = [ordered]@{
  azure_ad = ($ds -match 'AzureAdJoined\s*:\s*YES'); enterprise = ($ds -match 'EnterpriseJoined\s*:\s*YES')
  domain = [bool]$cs.PartOfDomain; workplace = ($ds -match 'WorkplaceJoined\s*:\s*YES')
  mdm_enrollments = $mdm; autopilot_tenant = $(if ($apTenant) { $apTenant } else { $null })
}

$bl = $null
if ($isAdmin) { $bl = Q { Get-BitLockerVolume -MountPoint $env:SystemDrive } }
if ($bl) {
  $r.bitlocker = [ordered]@{ protection_on = ("$($bl.ProtectionStatus)" -eq 'On'); volume_status = "$($bl.VolumeStatus)"; percent = (N $bl.EncryptionPercentage) }
} else {
  $shellState = Q { (New-Object -ComObject Shell.Application).NameSpace($env:SystemDrive + '\').Self.ExtendedProperty('System.Volume.BitLockerProtection') }
  if ($null -ne $shellState) {
    $vs = 'Unknown'
    if ($shellState -eq 2) { $vs = 'FullyDecrypted' }
    $r.bitlocker = [ordered]@{ protection_on = (@(1, 3, 5) -contains [int]$shellState); volume_status = $vs; percent = $null }
  } else { $r.bitlocker = $null }
}

$tpm = $null
if ($isAdmin) { $tpm = Q { Get-Tpm } }
if ($tpm) {
  $spec = "$((Q { Get-CimInstance -Namespace root\cimv2\security\microsofttpm -ClassName Win32_Tpm }).SpecVersion)"
  $r.tpm = [ordered]@{ present = [bool]$tpm.TpmPresent; ready = [bool]$tpm.TpmReady; version = ($spec -split ',')[0].Trim() }
} else { $r.tpm = $null }
$sb = Q { (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\SecureBoot\State').UEFISecureBootEnabled }
$r.secure_boot = $(if ($null -eq $sb) { $null } else { [int]$sb -eq 1 })

# BIOS password: only Lenovo, HP and (newer) Dell expose it to Windows.
$bp = [ordered]@{ source = $null; set = $null; detail = $null }
$lp = Q { Get-CimInstance -Namespace root\wmi -ClassName Lenovo_BiosPasswordSettings }
if ($lp) {
  # PasswordState is a bit mask: 1 power-on, 2 supervisor, 4 hard disk, 8 system management.
  $st = [int]$lp.PasswordState
  $kinds = @()
  if ($st -band 1) { $kinds += 'power-on' }
  if ($st -band 2) { $kinds += 'supervisor' }
  if ($st -band 4) { $kinds += 'hard disk' }
  if ($st -band 8) { $kinds += 'system management' }
  if (($st -band (-bnot 15)) -ne 0) { $kinds += ('other (state ' + $st + ')') }
  $bp.source = 'lenovo'; $bp.set = ($st -ne 0); $bp.detail = ($kinds -join ', ')
}
if ($null -eq $bp.set) {
  $hpw = @(Q { Get-CimInstance -Namespace root\HP\InstrumentedBIOS -ClassName HP_BIOSPassword })
  if ($hpw.Count) {
    $setOnes = @($hpw | Where-Object { [int]$_.IsSet -eq 1 } | ForEach-Object { "$($_.Name)" })
    $bp.source = 'hp'; $bp.set = ($setOnes.Count -gt 0); $bp.detail = ($setOnes -join ', ')
  }
}
if ($null -eq $bp.set) {
  $dpw = @(Q { Get-CimInstance -Namespace root\dcim\sysman\wmisecurity -ClassName PasswordObject })
  if ($dpw.Count) {
    $setOnes = @($dpw | Where-Object { [int]$_.IsPasswordSet -eq 1 } | ForEach-Object { "$($_.NameId)" })
    $bp.source = 'dell'; $bp.set = ($setOnes.Count -gt 0); $bp.detail = ($setOnes -join ', ')
  }
}
$r.bios_password = $bp

# Theft tracking (Computrace / Absolute): the Windows agent, the firmware
# injection slot (WPBT drops wpbbin.exe), and the brand's own BIOS setting.
$sys32 = Join-Path $env:windir 'System32'
$agent = (Test-Path (Join-Path $sys32 'rpcnet.exe')) -or (Test-Path (Join-Path $sys32 'rpcnetp.exe')) -or (@(Q { Get-Service -Name rpcnet, rpcnetp -ErrorAction SilentlyContinue }).Count -gt 0)
$states = @()
$states += @(Q { Get-CimInstance -Namespace root\wmi -ClassName Lenovo_BiosSetting } | Where-Object { "$($_.CurrentSetting)" -match 'Computrace|Absolute' } | ForEach-Object { "$($_.CurrentSetting)" })
$states += @(Q { Get-CimInstance -Namespace root\HP\InstrumentedBIOS -ClassName HP_BIOSSetting } | Where-Object { "$($_.Name)" -match 'Absolute|Computrace|Persistence' } | ForEach-Object { "$($_.Name)=$($_.CurrentValue)$($_.Value)" })
$states += @(Q { Get-CimInstance -Namespace root\dcim\sysman\biosattributes -ClassName EnumerationAttribute } | Where-Object { "$($_.AttributeName)" -match 'Absolute|Computrace' } | ForEach-Object { "$($_.AttributeName)=$($_.CurrentValue)" })
$r.computrace = [ordered]@{ windows_agent = $agent; wpbt_binary = (Test-Path (Join-Path $sys32 'wpbbin.exe')); bios_state = $(if ($states.Count) { $states -join '; ' } else { $null }) }

$basic = @(Q { Get-CimInstance Win32_VideoController } | Where-Object { "$($_.Name)" -match 'Basic Display|Basic Render' -or "$($_.PNPDeviceID)" -match '^ROOT\\BASICDISPLAY' }).Count -gt 0
$bc = @(Q { Get-CimInstance -Namespace root\wmi -ClassName WmiMonitorBrightness }).Count
$r.display = [ordered]@{ basic_adapter = $basic; brightness_control = ($bc -gt 0) }
# Devices per feature (camera, audio, Wi-Fi, Bluetooth, keyboard, touchpad,
# fingerprint, card reader, USB...), with Device Manager state and driver, so
# Troubleshoot can tell "no driver / disabled" (software) from "not on the bus"
# (hardware). Also camera/mic privacy switches and the services they need.
$sigMap = @{}
foreach ($sd in @(Q { Get-CimInstance Win32_PnPSignedDriver })) { if ($sd.DeviceID) { $sigMap["$($sd.DeviceID)".ToUpper()] = $sd } }
$devClasses = 'Camera|Image|MEDIA|AudioEndpoint|Net|Bluetooth|Keyboard|Mouse|HIDClass|Biometric|SmartCardReader|SDHost|USB|Display|Monitor|Battery|DiskDrive|SCSIAdapter|HDC'
$r.devices = @(Q { Get-CimInstance Win32_PnPEntity } | Where-Object { "$($_.PNPClass)" -match ('^(' + $devClasses + ')$') } | Select-Object -First 220 | ForEach-Object {
  $sg = $sigMap["$($_.DeviceID)".ToUpper()]
  [ordered]@{ name = "$($_.Name)"; class = "$($_.PNPClass)"; code = [int]$_.ConfigManagerErrorCode; id = "$($_.DeviceID)"
    driver = $(if ($sg) { "$($sg.DriverVersion)" } else { $null }); provider = $(if ($sg) { "$($sg.DriverProviderName)" } else { $null }) }
})
function Consent($k) {
  $out = [ordered]@{ user = $null; machine = $null }
  $u = Q { (Get-ItemProperty ('HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\' + $k) -ErrorAction Stop).Value }
  $m = Q { (Get-ItemProperty ('HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\' + $k) -ErrorAction Stop).Value }
  if ($u) { $out.user = "$u" }
  if ($m) { $out.machine = "$m" }
  $out
}
$r.privacy = [ordered]@{ camera = (Consent 'webcam'); microphone = (Consent 'microphone') }
$r.services = [ordered]@{}
foreach ($sn in 'Audiosrv', 'AudioEndpointBuilder', 'bthserv', 'WlanSvc', 'FrameServer') {
  $sv = Q { Get-Service -Name $sn -ErrorAction Stop }
  if ($sv) { $r.services[$sn] = [ordered]@{ status = "$($sv.Status)"; start = "$($sv.StartType)" } }
}
$wl = "$(Q { (& netsh.exe wlan show interfaces 2>$null | Out-String) })"
$r.wifi_radio = $(if ($wl -match 'Software Off') { 'software_off' } elseif ($wl -match 'Hardware Off') { 'hardware_off' } elseif ($wl -match 'State\s*:') { 'on' } else { $null })
$rbKeys = @('HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired', 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending')
# Microsoft 365 / Office (Click-to-Run): installed? still installing? and, if
# neither, the last lines of the Office installer's own log (why it failed).
$c2r = Q { Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Office\ClickToRun\Configuration' }
$offInstalled = OfficeInstalled
$offBusy = OfficeBusy
$offErr = $null
if (-not $offInstalled -and -not $offBusy) {
  $lg = Get-ChildItem @((Join-Path $env:SystemRoot 'Temp'), $env:TEMP) -Filter '*.log' -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '^[A-Za-z0-9-]+-\d{8}-\d{4}[a-z]?\.log$' } | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if ($lg) {
    $offErr = (@(Select-String -Path $lg.FullName -Pattern 'error|fail|0x8[0-9A-Fa-f]{7}' -ErrorAction SilentlyContinue | Select-Object -Last 3 | ForEach-Object { "$($_.Line)".Trim() }) -join ' | ')
    if ($offErr.Length -gt 400) { $offErr = $offErr.Substring($offErr.Length - 400) }
  }
}
$r.office = [ordered]@{ installed = $offInstalled; installing = $offBusy; version = "$($c2r.VersionToReport)"; products = "$($c2r.ProductReleaseIds)"; error = $offErr }
$r.windows_update = [ordered]@{ reboot_pending = (@($rbKeys | Where-Object { Test-Path $_ }).Count -gt 0) }
$r.problem_devices = @(Q { Get-CimInstance Win32_PnPEntity } | Where-Object { $_.ConfigManagerErrorCode -ne 0 -and $_.ConfigManagerErrorCode -ne 45 } |
  Select-Object -First 40 | ForEach-Object { [ordered]@{ name = "$($_.Name)"; class = "$($_.PNPClass)"; code = [int]$_.ConfigManagerErrorCode } })

$r.events = @(Q { Get-WinEvent -FilterHashtable @{ LogName = 'System'; Id = 41, 6008, 7, 51, 129, 153, 17, 18, 19, 47, 1001; StartTime = (Get-Date).AddDays(-90) } -MaxEvents 200 -ErrorAction Stop } |
  ForEach-Object { [ordered]@{ id = [int]$_.Id; provider = "$($_.ProviderName)"; time = $_.TimeCreated.ToString('s') } })

$ps = [System.Windows.Forms.SystemInformation]::PowerStatus
$r.power = [ordered]@{ on_ac = ("$($ps.PowerLineStatus)" -eq 'Online'); percent = [int]([double]$ps.BatteryLifePercent * 100) }
$holder.r = $r
}

# Opens the test page on this laptop -- at the start, and again when the ERP
# asks for some checks to be tested again ("Test again", 2026-12-19).
function OpenTestPage {
  $url = $Base + '/qc-test/' + $Code
  $roots = @($env:ProgramFiles, (Q { (Get-Item 'Env:ProgramFiles(x86)').Value }), $env:LOCALAPPDATA) | Where-Object { $_ }
  function FindExe($rel) { foreach ($p in $roots) { $f = Join-Path $p $rel; if (Test-Path $f) { return $f } }; return $null }
  function MajorOf($exe) { try { return [int](((Get-Item $exe).VersionInfo.ProductVersion -split '[.]')[0]) } catch { return 0 } }
  $skipFirstRun = @('--no-first-run', '--no-default-browser-check')
  $opened = $null
  $chromeExe = FindExe 'Google\Chrome\Application\chrome.exe'
  $edgeExe = FindExe 'Microsoft\Edge\Application\msedge.exe'
  if ($chromeExe -and (MajorOf $chromeExe) -ge 111) {
    Q { Start-Process -FilePath $chromeExe -ArgumentList ($skipFirstRun + $url) }; $opened = 'Chrome'
  } elseif ($edgeExe) {
    $ev = MajorOf $edgeExe
    if ($ev -gt 0 -and $ev -lt 111) {
      Say ('  Edge ' + $ev + ' on this laptop is too old for the test page. Updating Edge first (1-3 minutes)...') Yellow
      $upd = FindExe 'Microsoft\EdgeUpdate\MicrosoftEdgeUpdate.exe'
      if ($upd) {
        $pr = Q { Start-Process -FilePath $upd -ArgumentList '/ua /installsource scheduler' -PassThru }
        if ($pr) { [void]$pr.WaitForExit(180000) }
        $sw = [Diagnostics.Stopwatch]::StartNew()
        while ((MajorOf $edgeExe) -lt 111 -and $sw.Elapsed.TotalSeconds -lt 120) { Start-Sleep -Seconds 5 }
      }
      $ev = MajorOf $edgeExe
      if ($ev -lt 111) { Say ('  Edge is still version ' + $ev + '. If the page stays blank, install Google Chrome and open the address below.') Yellow }
      else { Say ('  Edge updated to ' + $ev + '.') Green }
    }
    Q { Start-Process -FilePath $edgeExe -ArgumentList ($skipFirstRun + $url) }; $opened = 'Edge'
  } else {
    Q { Start-Process $url }; $opened = 'the default browser'
  }
  Say ('  Opened in ' + $opened + '. Do the steps on that page. Keep this window open.')
  Say ('  If no page opened, type this address in Chrome or Edge:  ' + $url)
}

if ($Reconnect) {
  # Run again after the script stopped: the tests already finished, so just
  # reconnect the live link (USB, charger, screens) -- re-sending the hardware
  # report would wipe the finished test results.
  $r = [ordered]@{ battery = $null }
  Say ''
  Say '  Reconnected. The background tests already finished, so they are not repeated.' Green
  Say '  Carry on with the test page that is already open. Keep this window open.'
} else {

# ---------------------------------------------------------------- 1. facts

Say ''
Say '[1/3] Reading hardware details (about 40 seconds)...'
Collect | Out-Null
$r = $holder.r

$resp = Post ('/api/qc-agent/' + $Code + '/report') $r
if (-not $resp -or $resp.gone) {
  Say ''
  if ($resp.gone) { Say 'This code is no longer valid (already saved or expired). Start a new Auto Check in the ERP.' Red }
  else { Say 'Could not send the results to the ERP. Check the internet connection and that the code is still valid, then run the line again.' Red }
  return
}
Say ('  Sent. Found: ' + $r.system.manufacturer + ' ' + $r.system.model + ', serial ' + $r.bios.serial) Green

# ---------------------------------------------------------------- 2. test page
Say ''
Say '[2/3] Opening the test page in the browser...'
# A fresh Windows ships an old Edge that only updates itself later, and shows a
# welcome screen on first launch instead of the link. So: Chrome if it's
# installed; otherwise update an old Edge with its own updater, then open it
# past the welcome screen. The address is always printed as a fallback.
OpenTestPage

}

# ---------------------------------------------------------------- 3. background tests
$csharp = @'
using System;
using System.IO;
using System.Threading;
using System.Diagnostics;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

public static class DbQc {
  public static volatile int Progress;
  public static volatile bool StopBurn;
  public static volatile string Error;
  public static long[] RamResult;
  public static double[] DiskResult;

  static ulong Next(ref ulong x) { x ^= x << 13; x ^= x >> 7; x ^= x << 17; return x; }

  // Fill most free RAM with a pseudo-random pattern, read it all back, repeat
  // with new seeds (alternate passes inverted) until the time budget is used.
  public static void StartRam(long targetBytes, int seconds) {
    RamResult = null; Error = null; Progress = 0;
    var th = new Thread(() => {
      try { RamResult = Ram(targetBytes, seconds); } catch (Exception e) { Error = e.Message; RamResult = new long[] { 0, 0, 0, 0 }; }
    });
    th.IsBackground = true; th.Start();
  }

  static long[] Ram(long targetBytes, int seconds) {
    const long CHUNK_BYTES = 64L * 1024 * 1024;
    var chunks = new List<long[]>();
    try {
      while ((chunks.Count + 1) * CHUNK_BYTES <= targetBytes) chunks.Add(new long[CHUNK_BYTES / 8]);
    } catch (OutOfMemoryException) {
      if (chunks.Count > 0) chunks.RemoveAt(chunks.Count - 1);
    }
    var sw = Stopwatch.StartNew();
    long errors = 0; int passes = 0;
    while (true) {
      ulong seed = 0x9E3779B97F4A7C15UL * (ulong)(passes + 1);
      bool invert = (passes % 2) == 1;
      for (int c = 0; c < chunks.Count; c++) {
        long[] a = chunks[c]; ulong x = seed ^ ((ulong)(c + 1) << 32);
        for (int i = 0; i < a.Length; i++) { long val = (long)Next(ref x); a[i] = invert ? ~val : val; }
      }
      for (int c = 0; c < chunks.Count; c++) {
        long[] a = chunks[c]; ulong x = seed ^ ((ulong)(c + 1) << 32);
        for (int i = 0; i < a.Length; i++) { long val = (long)Next(ref x); if (a[i] != (invert ? ~val : val)) errors++; }
      }
      passes++;
      Progress = (int)Math.Min(100, sw.Elapsed.TotalSeconds * 100 / seconds);
      if ((sw.Elapsed.TotalSeconds >= seconds && passes >= 2) || passes >= 60) break;
    }
    long mb = chunks.Count * 64L;
    chunks.Clear(); chunks = null; GC.Collect();
    Progress = 100;
    return new long[] { mb, passes, errors, (long)sw.Elapsed.TotalSeconds };
  }

  // Full load on every core, at below-normal priority so the test page stays usable.
  public static void StartBurn() {
    StopBurn = false;
    for (int t = 0; t < Environment.ProcessorCount; t++) {
      var th = new Thread(() => {
        double v = 1.0001;
        while (!StopBurn) { for (int i = 0; i < 200000; i++) { v = Math.Sqrt(v * v + 1.0001) * 1.0000001; } }
        if (v == 42) Console.Write("");
      });
      th.IsBackground = true; th.Priority = ThreadPriority.BelowNormal; th.Start();
    }
  }

  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr sec, uint disposition, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool WriteFile(SafeFileHandle h, IntPtr buf, uint count, out uint done, IntPtr overlapped);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool ReadFile(SafeFileHandle h, IntPtr buf, uint count, out uint done, IntPtr overlapped);

  const int BLOCK = 4 * 1024 * 1024;

  static void Fill(byte[] buf, long[] tmp, int block) {
    ulong x = 0xD1B54A32D192ED03UL ^ ((ulong)(block + 1) * 0x9E3779B97F4A7C15UL);
    for (int i = 0; i < tmp.Length; i++) tmp[i] = (long)Next(ref x);
    Buffer.BlockCopy(tmp, 0, buf, 0, BLOCK);
  }

  public static void StartDisk(string path, int mb) {
    DiskResult = null; Error = null; Progress = 0;
    var th = new Thread(() => {
      try { DiskResult = Disk(path, mb); } catch (Exception e) { Error = e.Message; DiskResult = new double[] { 0, 0, 0, 0, 0 }; }
      try { File.Delete(path); } catch { }
    });
    th.IsBackground = true; th.Start();
  }

  // Write a file with the OS cache bypassed, read it back the same way and
  // compare every block -- so it tests the disk itself, not RAM.
  static double[] Disk(string path, int mb) {
    int blocks = mb / 4;
    // Unbuffered I/O needs a sector-aligned buffer: over-allocate and align to 4 KB.
    IntPtr raw = Marshal.AllocHGlobal(BLOCK + 4096);
    IntPtr mem = new IntPtr((raw.ToInt64() + 4095) & ~4095L);
    byte[] want = new byte[BLOCK]; byte[] got = new byte[BLOCK]; long[] tmp = new long[BLOCK / 8];
    long mismatches = 0, ioErrors = 0;
    var timer = new Stopwatch();
    try {
      using (var h = CreateFile(path, 0x40000000u, 0u, IntPtr.Zero, 2u, 0xA0000000u, IntPtr.Zero)) {
        if (h.IsInvalid) throw new Exception("could not create the test file (error " + Marshal.GetLastWin32Error() + ")");
        for (int b = 0; b < blocks; b++) {
          Fill(want, tmp, b); Marshal.Copy(want, 0, mem, BLOCK);
          uint n; timer.Start();
          bool ok = WriteFile(h, mem, (uint)BLOCK, out n, IntPtr.Zero);
          timer.Stop();
          if (!ok || n != BLOCK) ioErrors++;
          Progress = b * 50 / blocks;
        }
      }
      double writeSec = timer.Elapsed.TotalSeconds; timer.Reset();
      using (var h = CreateFile(path, 0x80000000u, 1u, IntPtr.Zero, 3u, 0x20000000u, IntPtr.Zero)) {
        if (h.IsInvalid) throw new Exception("could not reopen the test file (error " + Marshal.GetLastWin32Error() + ")");
        for (int b = 0; b < blocks; b++) {
          uint n; timer.Start();
          bool ok = ReadFile(h, mem, (uint)BLOCK, out n, IntPtr.Zero);
          timer.Stop();
          if (!ok || n != BLOCK) { ioErrors++; continue; }
          Marshal.Copy(mem, got, 0, BLOCK); Fill(want, tmp, b);
          for (int i = 0; i < BLOCK; i++) { if (want[i] != got[i]) { mismatches++; break; } }
          Progress = 50 + b * 50 / blocks;
        }
      }
      double readSec = timer.Elapsed.TotalSeconds;
      Progress = 100;
      return new double[] { mb, Math.Round(mb / Math.Max(writeSec, 0.001)), Math.Round(mb / Math.Max(readSec, 0.001)), mismatches, ioErrors };
    } finally { Marshal.FreeHGlobal(raw); }
  }
}
'@

$bgFile = Join-Path $env:TEMP ('dbqc_' + $Code + '.json')
$diskPath = Join-Path $env:TEMP ('dbqc_' + $Code + '_disk.bin')
Q { Remove-Item $bgFile -Force }

# Maker updates (Lenovo, HP, Dell), from each maker's own official catalog:
#   Lenovo: download.lenovo.com/catalog/<machine type>_Win10|Win11.xml + package descriptors
#   HP:     hpia.hpcloud.hp.com/ref/<board>/<board>_64_<os>.<release>.cab + each softpaq's .cva
#   Dell:   downloads.dell.com/catalog/CatalogIndexPC.cab -> the model's catalog (by system SKU)
# Each says which hardware / BIOS a package fits and how to tell it's installed.
# Nothing of the makers' tools is installed. Modes:
#   list     - only work out what is available
#   drivers  - also install every available driver (never BIOS/firmware)
#   selected - install exactly $pick (ids chosen on the ERP screen; BIOS/firmware
#              go last because their flashers restart the computer)
# Every download is checked against the catalog's SHA-1 / SHA-256.
# (The variable keeps its first name, $lenScan, because the plumbing uses it.)
$lenScan = {
  param($mode, $pick, $base, $code)
  $ErrorActionPreference = 'SilentlyContinue'
  $o = [ordered]@{ vendor = $null; mt = $null; model = $null; catalog = $null; error = $null; bios = $null; packages = @(); results = @(); reboot_required = $false; state = 'done' }
  function Progress($text) {
    if (-not $base) { return }
    $body = [Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject ([ordered]@{ progress = $text; results = $o.results }) -Depth 5 -Compress))
    try { Invoke-RestMethod -Uri ($base + '/api/qc-agent/' + $code + '/lenovo') -Method Post -Body $body -ContentType 'application/json; charset=utf-8' -TimeoutSec 20 -UseBasicParsing | Out-Null } catch {}
  }
  try {
    $cs = Get-CimInstance Win32_ComputerSystem
    $man = "$($cs.Manufacturer)".Trim()
    $o.model = "$($cs.Model)".Trim()
    $build = [int](Get-CimInstance Win32_OperatingSystem).BuildNumber
    $is64 = [Environment]::Is64BitOperatingSystem
    $biosLevel = "$((Get-CimInstance Win32_BIOS).SMBIOSBIOSVersion)".Trim()
    $o.bios = $biosLevel
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $wc = New-Object Net.WebClient
    $wc.Encoding = [Text.Encoding]::UTF8

    $hw = New-Object System.Collections.Generic.List[string]
    foreach ($d in (Get-CimInstance Win32_PnPEntity)) { foreach ($h in (@($d.HardwareID) + @($d.CompatibleID))) { if ($h) { $hw.Add("$h".ToUpper()) } } }
    $drv = @{}
    foreach ($sd in (Get-CimInstance Win32_PnPSignedDriver)) {
      if ($sd.HardWareID -and $sd.DriverVersion) { $k = "$($sd.HardWareID)".ToUpper(); if (-not $drv.ContainsKey($k)) { $drv[$k] = "$($sd.DriverVersion)" } }
    }
    function Present($list) { foreach ($x in $list) { $u = "$x".ToUpper(); foreach ($h in $hw) { if ($h.StartsWith($u)) { return $true } } }; return $false }
    function VerParts($v) { @(("$v" -replace '[^0-9.]', '').Split('.') | Where-Object { $_ -ne '' } | ForEach-Object { [long]$_ }) }
    function VerGe($a, $b) {
      $x = @(VerParts $a); $y = @(VerParts $b)
      for ($i = 0; $i -lt [math]::Max($x.Count, $y.Count); $i++) {
        $p = 0; $q = 0
        if ($i -lt $x.Count) { $p = $x[$i] }
        if ($i -lt $y.Count) { $q = $y[$i] }
        if ($p -gt $q) { return $true }
        if ($p -lt $q) { return $false }
      }
      return $true
    }
    function InstalledVer($list) {
      $best = $null
      foreach ($x in $list) { $u = "$x".ToUpper(); foreach ($k in $drv.Keys) { if ($k.StartsWith($u)) { $v = $drv[$k]; if (-not $best -or (VerGe $v $best)) { $best = $v } } } }
      return $best
    }
    function PresentToken($list) { foreach ($x in $list) { foreach ($h in $hw) { if ($h.Contains($x)) { return $true } } }; return $false }
    function InstalledToken($list) {
      $best = $null
      foreach ($x in $list) { foreach ($k in $drv.Keys) { if ($k.Contains($x)) { $v = $drv[$k]; if (-not $best -or (VerGe $v $best)) { $best = $v } } } }
      return $best
    }
    function LevelMatch($pats) { foreach ($p in $pats) { $re = '^' + ([regex]::Escape("$p")).Replace('\*', '.*'); if ($biosLevel -match $re) { return $true } }; return $false }
    # A maker catalog that ships as a CAB: download, open with Windows' own expand.exe, return the XML.
    function CabXml($url, $name) {
      $dir = $env:SystemDrive + '\dbqc_cat\' + $name
      New-Item -ItemType Directory -Force -Path $dir | Out-Null
      $cab = Join-Path $dir 'c.cab'
      $wc.DownloadFile($url, $cab)
      & expand.exe $cab -F:* $dir | Out-Null
      $f = Get-ChildItem -Path $dir -Filter *.xml | Select-Object -First 1
      if (-not $f) { return $null }
      return [xml]([IO.File]::ReadAllText($f.FullName))
    }
    # The one installer for every maker: get the file, checksum, extract, silent install, exit code.
    # The file comes from our driver library first -- C:\DBDrivers (copied from the
    # pen drive at install) or a DB pen drive plugged in -- else from the maker.
    # Either way it must match the maker catalog's checksum.
    function LocalCopy($s) {
      $roots = @('C:\DBDrivers')
      foreach ($d in [IO.DriveInfo]::GetDrives()) { if ($d.IsReady -and $d.Name -ne ($env:SystemDrive + '\')) { $roots += (Join-Path $d.RootDirectory.FullName 'db\driverlib') } }
      foreach ($r in $roots) { $p = Join-Path $r ('pool\' + $o.vendor + '\' + $s.file); if (Test-Path -LiteralPath $p) { return $p } }
      return $null
    }
    function InstallSpec($s) {
      $dir = $env:SystemDrive + '\dbqc_upd\' + $s.id
      New-Item -ItemType Directory -Force -Path $dir | Out-Null
      $exe = Join-Path $dir $s.file
      $hash = "$($s.hash)".Trim().ToUpper()
      $alg = 'SHA256'
      if ($hash.Length -eq 40) { $alg = 'SHA1' }
      $ok = $false
      $lc = LocalCopy $s
      if ($lc -and $hash) {
        Copy-Item -LiteralPath $lc -Destination $exe -Force
        if ((Get-FileHash -Path $exe -Algorithm $alg).Hash.ToUpper() -eq $hash) { $ok = $true } else { Remove-Item $exe -Force }
      }
      if (-not $ok) {
        try { $wc.DownloadFile($s.url, $exe) } catch { return 'download failed' }
        if (-not $hash -or (Get-FileHash -Path $exe -Algorithm $alg).Hash.ToUpper() -ne $hash) { Remove-Item $exe -Force; return 'checksum did not match - not installed' }
      }
      if ($s.extract) { $p1 = Start-Process -FilePath 'cmd.exe' -ArgumentList ('/c ' + "$($s.extract)".Replace('%PACKAGEPATH%', $dir)) -WorkingDirectory $dir -Wait -PassThru -WindowStyle Hidden }
      $cmd = "$($s.cmd)".Replace('%PACKAGEPATH%', $dir).Trim()
      if (-not $cmd) { return 'no install command' }
      $p2 = Start-Process -FilePath 'cmd.exe' -ArgumentList ('/c ' + $cmd) -WorkingDirectory $dir -Wait -PassThru -WindowStyle Hidden
      if (@($s.rcs) -contains "$($p2.ExitCode)") { return 'ok' }
      return ('installer returned ' + $p2.ExitCode)
    }
    function Want($item) {
      if ($item.status -ne 'available') { return $false }
      if ($mode -eq 'drivers' -and $item.kind -eq 'driver') { return $true }
      if ($mode -eq 'selected' -and (@($pick) -contains $item.id)) { return $true }
      return $false
    }
    # This step can follow Windows Update replacing the network driver: give the
    # connection up to 3 minutes to come back before asking the maker.
    $mkHost = $null
    if ($man -match 'LENOVO') { $o.vendor = 'lenovo'; $mkHost = 'download.lenovo.com' }
    elseif ($man -match '^HP|Hewlett') { $o.vendor = 'hp'; $mkHost = 'hpia.hpcloud.hp.com' }
    elseif ($man -match 'Dell') { $o.vendor = 'dell'; $mkHost = 'downloads.dell.com' }
    if ($mkHost) {
      $netOk = $false
      for ($w = 0; $w -lt 36; $w++) { try { [void][Net.Dns]::GetHostAddresses($mkHost); $netOk = $true; break } catch { Start-Sleep -Seconds 5 } }
      if (-not $netOk) { $o.error = 'no internet - could not reach ' + $mkHost + '. Connect the laptop, then press Check again'; return $o }
    }
    $todo = @()

    if ($man -match 'LENOVO') {
      # ---------------- Lenovo: per-model catalog + package descriptors ----------------
      $o.vendor = 'lenovo'
      $model = "$($cs.Model)".Trim()
      if ($model.Length -lt 4) { $o.error = 'unknown machine type'; return $o }
      $mt = $model.Substring(0, 4).ToUpper()
      $o.mt = $mt
      $win = 'Win10'
      if ($build -ge 22000) { $win = 'Win11' }
      $o.catalog = 'https://download.lenovo.com/catalog/' + $mt + '_' + $win + '.xml'
      $cat = [xml]($wc.DownloadString($o.catalog).TrimStart([char]0xFEFF))
      $vb = @{ '1507' = 10240; '1511' = 10586; '1607' = 14393; '1703' = 15063; '1709' = 16299; '1803' = 17134; '1809' = 17763; '1903' = 18362; '1909' = 18363; '2004' = 19041 }
      foreach ($pkgRef in $cat.packages.package) {
        $loc = "$($pkgRef.location)".Trim()
        $dx = $null
        try { $dx = [xml]($wc.DownloadString($loc).TrimStart([char]0xFEFF)) } catch {}
        if (-not $dx) { continue }
        $pk = $dx.Package
        $title = "$($dx.SelectSingleNode('/Package/Title/Desc').InnerText)".Trim()
        $ptype = "$($dx.SelectSingleNode('/Package/PackageType').type)"
        $isBios = ("$($pk.name)" -like 'BIOS_*') -or $ptype -eq '3'
        $isFw = (-not $isBios) -and ($ptype -eq '4' -or "$($pkgRef.category)" -match 'Firmware' -or $title -match 'Firmware')
        $kind = 'driver'
        if ($isBios) { $kind = 'bios' } elseif ($isFw) { $kind = 'firmware' }
        $item = [ordered]@{ id = "$($pk.id)"; title = $title; version = "$($pk.version)"; category = "$($pkgRef.category)"; kind = $kind; status = 'not_applicable'; installed = $null; reason = $null }
        $fits = $true
        if ($is64 -and $title -match '\[32\]') { $fits = $false }
        if ((-not $is64) -and $title -match '\[64\]') { $fits = $false }
        $m = [regex]::Match($title, '(\d{4}) (or earlier|or older|only|or later)', 'IgnoreCase')
        if ($m.Success -and $vb.ContainsKey($m.Groups[1].Value)) {
          $b = $vb[$m.Groups[1].Value]; $w = $m.Groups[2].Value.ToLower()
          if (($w -eq 'or earlier' -or $w -eq 'or older') -and $build -gt $b) { $fits = $false }
          if ($w -eq 'only' -and $build -ne $b) { $fits = $false }
          if ($w -eq 'or later' -and $build -lt $b) { $fits = $false }
        }
        if (-not $fits) { $item.reason = 'not for this Windows'; $o.packages += $item; continue }
        $deps = @($dx.SelectNodes('/Package/Dependencies/And/_Driver/HardwareID | /Package/Dependencies/And/_PnPID | /Package/Dependencies/And/Or/_PnPID | /Package/Dependencies/And/Or/_Driver/HardwareID | /Package/Dependencies/_PnPID | /Package/Dependencies/_Driver/HardwareID') | ForEach-Object { $_.InnerText.Trim() })
        $vers = @($dx.SelectNodes('/Package/DetectVersion/_PnPID') | ForEach-Object { $_.InnerText.Trim() })
        $levels = @($dx.SelectNodes('/Package/Dependencies/And/_Bios/Level | /Package/Dependencies/_Bios/Level') | ForEach-Object { $_.InnerText.Trim() })
        $present = $true
        if ($deps.Count) { $present = Present $deps } elseif ($vers.Count) { $present = Present $vers }
        if (-not $present) { $item.reason = 'hardware not in this computer'; $o.packages += $item; continue }
        if ($levels.Count -and -not (LevelMatch $levels)) { $item.reason = 'not for this BIOS version'; $o.packages += $item; continue }
        if ($isBios) {
          $done = @($dx.SelectNodes('/Package/DetectInstall//_Bios/Level') | ForEach-Object { $_.InnerText.Trim() })
          $item.installed = $biosLevel
          if ($done.Count -and (LevelMatch $done)) { $item.status = 'up_to_date' } else { $item.status = 'available' }
        } else {
          $det = @($dx.SelectNodes('/Package/DetectInstall//_Driver/HardwareID') | ForEach-Object { $_.InnerText.Trim() })
          $need = "$($dx.SelectSingleNode('/Package/DetectInstall//_Driver/Version').InnerText)".Trim().TrimEnd('^')
          if ($det.Count -and $need) {
            $have = InstalledVer $det
            $item.installed = $have
            if ($have -and (VerGe $have $need)) { $item.status = 'up_to_date' } else { $item.status = 'available' }
          } else { $item.status = 'unknown'; $item.reason = 'Lenovo checks this one in a way Auto Check does not read' }
        }
        $o.packages += $item
        if (Want $item) {
          $f = $dx.SelectSingleNode('/Package/Files/Installer/File')
          $ins = $dx.SelectSingleNode('/Package/Install')
          $rcs = @("$($ins.rc)".Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
          if (-not $rcs.Count) { $rcs = @('0') }
          $spec = [ordered]@{ id = $item.id; file = "$($f.Name)".Trim(); url = $loc.Substring(0, $loc.LastIndexOf('/') + 1) + "$($f.Name)".Trim(); hash = "$($f.CRC)"
            extract = "$($dx.SelectSingleNode('/Package/ExtractCommand').InnerText)".Trim(); cmd = "$($ins.SelectSingleNode('Cmdline').InnerText)".Trim(); rcs = $rcs
            reboot = ("$($dx.SelectSingleNode('/Package/Reboot').type)" -ne '0') }
          $todo += ,@($item, $spec)
        }
      }
    } elseif ($man -match '^HP|Hewlett') {
      # ---------------- HP: HP Image Assistant reference + each softpaq's CVA ----------------
      $o.vendor = 'hp'
      $board = "$((Get-CimInstance Win32_BaseBoard).Product)".Trim().ToLower()
      $o.mt = $board.ToUpper()
      if (-not $board) { $o.error = 'HP board ID not found'; return $o }
      $osv = '10.0'
      if ($build -ge 22000) { $osv = '11.0' }
      $dv = "$((Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion').DisplayVersion)".ToLower()
      $rels = @($dv)
      if ($osv -eq '11.0') { $rels += @('24h2', '23h2', '22h2', '21h2') } else { $rels += @('22h2', '21h2', '21h1', '2009') }
      $x = $null
      $netErr = $null
      foreach ($rel in ($rels | Where-Object { $_ } | Select-Object -Unique)) {
        $u = 'https://hpia.hpcloud.hp.com/ref/' + $board + '/' + $board + '_64_' + $osv + '.' + $rel + '.cab'
        try { $x = CabXml $u ('hp_' + $rel) } catch { $x = $null; if ("$($_.Exception.Message)" -notmatch '404') { $netErr = "$($_.Exception.Message)" } }
        if ($x) { $o.catalog = $u; break }
      }
      if (-not $x -and $netErr) { $o.error = 'could not download HP' + "'" + 's update list (' + $netErr + '). Press Check again when the internet works'; return $o }
      if (-not $x) { $o.error = 'HP has no update list for this model (' + $o.mt + ')'; return $o }
      $osTag = 'WT64_' + $dv.ToUpper()
      if ($osv -eq '11.0') { $osTag = 'W11_' + $dv.ToUpper() }
      function CvaSection($text, $name) {
        $mm = [regex]::Match($text, '(?ms)^\[' + [regex]::Escape($name) + '\]\s*$(.*?)(?=^\[|\z)')
        if (-not $mm.Success) { return @() }
        return @($mm.Groups[1].Value -split '\r?\n' | Where-Object { $_ -match '\S' -and $_ -notmatch '^\s*;' })
      }
      $cands = @()
      foreach ($u in @($x.ImagePal.Solutions.UpdateInfo)) {
        $cat = "$($u.Category)"
        if (-not ($cat -match '^Driver' -or $cat -eq 'BIOS' -or ($cat -match '^Firmware'))) { continue }
        $kind = 'driver'
        if ($cat -eq 'BIOS') { $kind = 'bios' } elseif ($cat -match '^Firmware') { $kind = 'firmware' }
        $item = [ordered]@{ id = "$($u.Id)"; title = "$($u.Name)"; version = "$($u.Version)"; category = $cat; kind = $kind; status = 'not_applicable'; installed = $null; reason = $null }
        $cva = ''
        try { $cva = $wc.DownloadString('https://' + "$($u.CvaUrl)") } catch {}
        if (-not $cva) { $item.status = 'unknown'; $item.reason = 'could not read HP package details'; $o.packages += $item; continue }
        $devs = @(CvaSection $cva 'Devices' | ForEach-Object { ($_ -split '=', 2)[0].Trim() } | Where-Object { $_ })
        if ($kind -eq 'bios') {
          $rom = @(CvaSection $cva 'DetailFileInformation' | Where-Object { $_ -match '=ROM,' }) | Select-Object -First 1
          $fam = $null
          if ($rom) { $fam = ("$rom" -split ',')[1].Trim() }
          $item.installed = $biosLevel
          if (-not $fam -or $biosLevel -notmatch ('^' + [regex]::Escape($fam) + '\b')) { $item.reason = 'not for this BIOS family'; $o.packages += $item; continue }
          $cur = [regex]::Match($biosLevel, '(\d+\.\d+(\.\d+)?)').Groups[1].Value
          if ($cur -and (VerGe $cur $item.version)) { $item.status = 'up_to_date' } else { $item.status = 'available' }
        } else {
          if (-not $devs.Count) { $item.status = 'unknown'; $item.reason = 'HP lists no hardware for it'; $o.packages += $item; continue }
          if (-not (Present $devs)) { $item.reason = 'hardware not in this computer'; $o.packages += $item; continue }
          $lines = @(CvaSection $cva 'DetailFileInformation')
          $line = @($lines | Where-Object { $_ -match (',' + [regex]::Escape($osTag) + '\s*$') }) | Select-Object -First 1
          if (-not $line) { $line = $lines | Select-Object -First 1 }
          $have = $null; $need = $null
          if ($line -and "$line".Contains('=')) {
            $fn = ("$line" -split '=', 2)[0].Trim()
            $parts = @((("$line" -split '=', 2)[1]) -split ',')
            $dirp = $parts[0].Replace('<WINDIR>', $env:windir).Replace('<DRIVERS>', $env:windir + '\System32\drivers').Replace('<PROGRAMFILES>', $env:ProgramFiles).Replace('<PROGRAMFILESDIR>', $env:ProgramFiles)
            if ($parts.Count -ge 5) { try { $need = (@($parts[1..4] | ForEach-Object { [Convert]::ToInt32($_.Trim(), 16) }) -join '.') } catch { $need = $null } }
            $fp = Join-Path $dirp $fn
            if ($need -and (Test-Path $fp)) { $vi = (Get-Item $fp).VersionInfo; $have = '' + $vi.FileMajorPart + '.' + $vi.FileMinorPart + '.' + $vi.FileBuildPart + '.' + $vi.FilePrivatePart }
          }
          if ($have -and $need) {
            $item.installed = $have
            if (VerGe $have $need) { $item.status = 'up_to_date' } else { $item.status = 'available' }
          } else {
            $dvh = InstalledVer $devs
            $item.installed = $dvh
            if (-not $dvh) { $item.status = 'available' }
            elseif ($item.version -match '^\d+(\.\d+)+$') { if (VerGe $dvh $item.version) { $item.status = 'up_to_date' } else { $item.status = 'available' } }
            else { $item.status = 'unknown'; $item.reason = 'installed version cannot be compared' }
          }
        }
        $cands += ,@($item, $u, $cva, $devs)
      }
      # Several HP packages can cover the same device (e.g. two camera driver
      # versions): keep only the newest, so an older one never goes on top.
      $claimed = @{}
      foreach ($cd in @($cands | Sort-Object { (@(VerParts $_[0].version) | ForEach-Object { '{0:D12}' -f $_ }) -join '.' } -Descending)) {
        $item = $cd[0]; $u = $cd[1]; $cva = $cd[2]; $devs = $cd[3]
        if ($item.kind -eq 'driver' -and $item.status -eq 'available') {
          $dup = $false
          foreach ($dv2 in $devs) { if ($claimed.ContainsKey($dv2.ToUpper())) { $dup = $true } }
          if ($dup) { $item.status = 'not_applicable'; $item.reason = 'a newer HP package covers the same hardware' }
          else { foreach ($dv2 in $devs) { $claimed[$dv2.ToUpper()] = $true } }
        }
        $o.packages += $item
        if (Want $item) {
          $rcs = @(CvaSection $cva 'ReturnCode' | Where-Object { $_ -match '^\s*(\d+):SUCCESS' } | ForEach-Object { ($_ -split ':', 2)[0].Trim() })
          if (-not $rcs.Count) { $rcs = @('0', '3010') }
          $file = $item.id + '.exe'
          $spec = [ordered]@{ id = $item.id; file = $file; url = 'https://' + "$($u.Url)"; hash = "$($u.SHA256)"
            extract = ($file + ' /s /e /f "%PACKAGEPATH%"'); cmd = "$($u.SilentInstall)".Trim(); rcs = $rcs; reboot = $true }
          $todo += ,@($item, $spec)
        }
      }
    } elseif ($man -match 'Dell') {
      # ---------------- Dell: Dell Command Update catalog (index -> per-model) ----------------
      $o.vendor = 'dell'
      $sku = "$((Get-ItemProperty 'HKLM:\HARDWARE\DESCRIPTION\System\BIOS').SystemSKU)".Trim().ToUpper()
      if (-not $sku) { $sku = "$($cs.SystemSKUNumber)".Trim().ToUpper() }
      $sku = $sku -replace '^0X', ''
      $o.mt = $sku
      if (-not $sku) { $o.error = 'Dell system ID not found'; return $o }
      $idx = CabXml 'https://downloads.dell.com/catalog/CatalogIndexPC.cab' 'dell_index'
      $path = $null
      foreach ($g in @($idx.ManifestIndex.GroupManifest)) {
        foreach ($mdl in @($g.SupportedSystems.Brand.Model)) { if ("$($mdl.systemID)".ToUpper() -eq $sku) { $path = "$($g.ManifestInformation.path)"; break } }
        if ($path) { break }
      }
      if (-not $path) { $o.error = 'Dell has no update list for this model (' + $sku + ')'; return $o }
      $o.catalog = 'https://downloads.dell.com/' + $path
      $mx = CabXml $o.catalog 'dell_model'
      $osPre = 'W10'
      if ($build -ge 22000) { $osPre = 'W21' }
      $best = @{}
      foreach ($c in @($mx.Manifest.SoftwareComponent)) {
        $type = "$($c.ComponentType.value)"
        if ($type -ne 'DRVR' -and $type -ne 'BIOS' -and $type -ne 'FRMW') { continue }
        $oses = @($c.SupportedOperatingSystems.OperatingSystem | ForEach-Object { "$($_.osCode)" })
        if ($oses.Count -and -not @($oses | Where-Object { $_.StartsWith($osPre) }).Count) { continue }
        $disp = @($c.Name.Display)[0]
        $title = $(if ($disp -is [string]) { $disp } else { "$($disp.InnerText)" }).Trim()
        # Dell gives chips as PCI vendor/device even when Windows shows them under
        # HDAUDIO\ or similar, so match the VEN_xxxx&DEV_yyyy pair anywhere in the ID
        # (the catalog is already this exact model's).
        $ids = @()
        foreach ($pi in @($c.SupportedDevices.Device.PCIInfo)) {
          if (-not $pi -or -not $pi.vendorID) { continue }
          $ids += ('VEN_' + $pi.vendorID + '&DEV_' + $pi.deviceID).ToUpper()
        }
        $kind = 'driver'
        if ($type -eq 'BIOS') { $kind = 'bios' } elseif ($type -eq 'FRMW') { $kind = 'firmware' }
        if ($kind -ne 'bios') {
          if (-not $ids.Count) { continue }
          if (-not (PresentToken $ids)) { continue }
        }
        $key = "$(@($c.SupportedDevices.Device)[0].componentID)"
        if (-not $key) { $key = $title }
        $ver = "$($c.vendorVersion)"
        if ($best.ContainsKey($key) -and (VerGe $best[$key].v $ver)) { continue }
        $sha = @($c.Cryptography.Hash | Where-Object { $_.algorithm -eq 'SHA256' })[0]
        $best[$key] = @{ v = $ver; c = $c; title = $title; kind = $kind; ids = $ids; sha = $(if ($sha -is [string]) { $sha } else { "$($sha.'#text')" }) }
      }
      # Two catalog entries for the same chip (e.g. two Intel graphics packages):
      # keep only the newest, so an older driver never goes on top of a newer one.
      $claimed = @{}
      $keep = @()
      # Versions sort as zero-padded numbers, not text (so 27.20 beats 6.0).
      foreach ($k in @($best.Keys | Sort-Object { (@(VerParts $best[$_].v) | ForEach-Object { '{0:D12}' -f $_ }) -join '.' } -Descending)) {
        $b = $best[$k]
        if ($b.kind -eq 'driver') {
          $dup = $false
          foreach ($id in $b.ids) { if ($claimed.ContainsKey($id) -and (VerGe $claimed[$id] $b.v)) { $dup = $true } }
          if ($dup) { continue }
          foreach ($id in $b.ids) { $claimed[$id] = $b.v }
        }
        $keep += $k
      }
      foreach ($k in $keep) {
        $b = $best[$k]
        $c = $b.c
        $item = [ordered]@{ id = "$($c.packageID)"; title = $b.title; version = $b.v; category = "$($c.Category.value)"; kind = $b.kind; status = 'available'; installed = $null; reason = $null }
        if ($b.kind -eq 'bios') {
          $item.installed = $biosLevel
          if (VerGe $biosLevel $b.v) { $item.status = 'up_to_date' }
        } else {
          $have = InstalledToken $b.ids
          $item.installed = $have
          if ($have -and (VerGe $have $b.v)) { $item.status = 'up_to_date' }
        }
        $o.packages += $item
        if (Want $item) {
          $p = "$($c.path)"
          $file = Split-Path $p -Leaf
          $cmd = '"%PACKAGEPATH%\' + $file + '" /s'
          if ($b.kind -eq 'bios') { $cmd += ' /r' }
          $spec = [ordered]@{ id = $item.id; file = $file; url = 'https://downloads.dell.com/' + $p; hash = $b.sha; extract = $null; cmd = $cmd; rcs = @('0', '2', '3', '6'); reboot = $true }
          $todo += ,@($item, $spec)
        }
      }
    } else {
      $o.vendor = 'other'
      $o.error = 'no maker catalog'
      return $o
    }

    # Drivers first, BIOS / firmware last (their flashers restart the computer).
    $ordered = @($todo | Where-Object { $_[0].kind -eq 'driver' }) + @($todo | Where-Object { $_[0].kind -ne 'driver' })
    foreach ($t in $ordered) {
      $item = $t[0]
      if ($item.kind -ne 'driver') {
        Add-Type -AssemblyName System.Windows.Forms
        $pw = [System.Windows.Forms.SystemInformation]::PowerStatus
        $pct = [int]([double]$pw.BatteryLifePercent * 100)
        if ("$($pw.PowerLineStatus)" -ne 'Online') { $o.results += [ordered]@{ id = $item.id; title = $item.title; result = 'not started: plug in the charger first' }; continue }
        if ($pct -lt 30) { $o.results += [ordered]@{ id = $item.id; title = $item.title; result = ('not started: battery at ' + $pct + '%, needs 30%') }; continue }
        $blv = Get-BitLockerVolume -MountPoint $env:SystemDrive -ErrorAction SilentlyContinue
        if ($blv -and "$($blv.ProtectionStatus)" -eq 'On') { Suspend-BitLocker -MountPoint $env:SystemDrive -RebootCount 1 | Out-Null }
        $o.results += [ordered]@{ id = $item.id; title = $item.title; result = 'flashing: the computer restarts by itself - do not switch it off' }
        $o.state = 'bios'
        Progress 'Updating the BIOS / firmware. The computer will restart by itself. Do not switch it off.'
        Start-Sleep -Seconds 6
      } else {
        Progress ('Installing ' + $item.title)
      }
      $res = InstallSpec $t[1]
      if ($item.kind -eq 'driver' -or $res -ne 'ok') {
        $o.results = @($o.results | Where-Object { $_.id -ne $item.id })
        $entry = [ordered]@{ id = $item.id; title = $item.title; result = $res }
        # A driver that installed OK goes into the ERP's driver library for this model.
        if ($res -eq 'ok' -and $item.kind -eq 'driver') { $entry.file = $t[1].file; $entry.url = $t[1].url; $entry.hash = $t[1].hash; $entry.version = $item.version }
        $o.results += $entry
      }
      if ($res -eq 'ok' -and $t[1].reboot) { $o.reboot_required = $true }
    }
    Remove-Item ($env:SystemDrive + '\dbqc_upd') -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item ($env:SystemDrive + '\dbqc_cat') -Recurse -Force -ErrorAction SilentlyContinue
    # The pen drive's driver copies for this model are used up after the driver step.
    if ($mode -eq 'drivers') { Remove-Item 'C:\DBDrivers' -Recurse -Force -ErrorAction SilentlyContinue }
  } catch { $o.error = $_.Exception.Message }
  $o
}

$lenScanText = $lenScan.ToString()

# Windows Update scan, shared by the background job and "Check again".
# Returns found drivers / Windows updates / firmware, and what it installed.
$wuScan = {
  param($install, $installSoftware)
  $o = [ordered]@{ searched = $false; error = $null; found = @(); software = @(); firmware = @(); installed = @(); reboot_required = $false }
  try {
    $us = New-Object -ComObject Microsoft.Update.Session
    $us.ClientApplicationID = 'DB Auto Check'
    $se = $us.CreateUpdateSearcher()
    $se.ServerSelection = 2
    $res = $se.Search('IsInstalled=0 and IsHidden=0')
    $o.searched = $true
    $coll = New-Object -ComObject Microsoft.Update.UpdateColl
    foreach ($u in $res.Updates) {
      $cats = @($u.Categories | ForEach-Object { "$($_.Name)" }) -join ', '
      $item = [ordered]@{ title = "$($u.Title)"; mb = [math]::Round([double]$u.MaxDownloadSize / 1MB, 1); severity = "$($u.MsrcSeverity)"; categories = $cats }
      if ([int]$u.Type -eq 2) {
        if ("$($u.DriverClass)" -match 'Firmware' -or "$($u.Title)" -match 'Firmware|BIOS') { $o.firmware += $item; continue }
        $o.found += $item
        if ($install) { if (-not $u.EulaAccepted) { try { $u.AcceptEula() } catch {} }; [void]$coll.Add($u) }
      } else {
        $o.software += $item
        # Never a feature update (a new Windows version: hours, done by hand) or an optional preview.
        $optional = ("$($u.Title)" -match 'Feature update to Windows|Upgrade to Windows|Preview') -or ($cats -match 'Upgrades')
        if ($installSoftware -and -not $optional) { if (-not $u.EulaAccepted) { try { $u.AcceptEula() } catch {} }; [void]$coll.Add($u) }
      }
    }
    if (($install -or $installSoftware) -and $coll.Count -gt 0) {
      $dl = $us.CreateUpdateDownloader(); $dl.Updates = $coll; [void]$dl.Download()
      $inst = $us.CreateUpdateInstaller(); $inst.Updates = $coll
      $ir = $inst.Install()
      for ($i = 0; $i -lt $coll.Count; $i++) {
        $code = [int]$ir.GetUpdateResult($i).ResultCode
        $o.installed += [ordered]@{ title = "$($coll.Item($i).Title)"; ok = ($code -eq 2 -or $code -eq 3) }
      }
      $o.reboot_required = [bool]$ir.RebootRequired
    }
  } catch { $o.error = $_.Exception.Message }
  $o
}
$wuScanText = $wuScan.ToString()

# Troubleshoot fixes: ONLY these actions, by id, never a free-form command.
# The ERP sends just fixes its own diagnosis proposed; this checks them again.
$fixScan = {
  param($ids, $base, $code, $wuText, $lenText)
  $ErrorActionPreference = 'SilentlyContinue'
  $o = [ordered]@{ state = 'done'; results = @(); reboot_required = $false }
  function Progress($text) {
    $body = [Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject ([ordered]@{ progress = $text; results = $o.results }) -Depth 5 -Compress))
    try { Invoke-RestMethod -Uri ($base + '/api/qc-agent/' + $code + '/fix') -Method Post -Body $body -ContentType 'application/json; charset=utf-8' -TimeoutSec 20 -UseBasicParsing | Out-Null } catch {}
  }
  $okSvc = @('Audiosrv', 'AudioEndpointBuilder', 'bthserv', 'WlanSvc', 'FrameServer')
  $vendorIds = @()
  foreach ($id in @($ids)) {
    $t = "$id"
    $kind = ($t -split ':', 2)[0]
    $arg = ''
    if ($t.Contains(':')) { $arg = ($t -split ':', 2)[1] }
    $res = 'not an allowed fix'
    try {
      if ($kind -eq 'enable_device' -and $arg) {
        Progress ('Switching on ' + $arg)
        Enable-PnpDevice -InstanceId $arg -Confirm:$false -ErrorAction Stop
        $res = 'ok'
      } elseif ($kind -eq 'reinstall_device' -and $arg) {
        Progress ('Reinstalling ' + $arg)
        & pnputil.exe /remove-device "$arg" | Out-Null
        Start-Sleep -Seconds 2
        & pnputil.exe /scan-devices | Out-Null
        Start-Sleep -Seconds 5
        $res = 'ok'
      } elseif ($kind -eq 'privacy_allow' -and ($arg -eq 'camera' -or $arg -eq 'microphone')) {
        Progress ('Allowing ' + $arg + ' access')
        $k = 'microphone'
        if ($arg -eq 'camera') { $k = 'webcam' }
        foreach ($root in 'HKCU:', 'HKLM:') {
          $p = $root + '\SOFTWARE\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\' + $k
          if (-not (Test-Path $p)) { New-Item -Path $p -Force | Out-Null }
          Set-ItemProperty -Path $p -Name Value -Value 'Allow'
        }
        $res = 'ok'
      } elseif ($kind -eq 'restart_service' -and ($okSvc -contains $arg)) {
        Progress ('Restarting ' + $arg)
        $svc = Get-Service -Name $arg -ErrorAction Stop
        if ("$($svc.StartType)" -eq 'Disabled') { Set-Service -Name $arg -StartupType Automatic }
        Restart-Service -Name $arg -Force -ErrorAction Stop
        $res = 'ok'
      } elseif ($kind -eq 'wifi_on') {
        Progress 'Switching Wi-Fi on'
        Get-NetAdapter -Physical | Where-Object { "$($_.PhysicalMediaType)" -match '802\.11' -or "$($_.InterfaceDescription)" -match 'Wi-?Fi|Wireless|WLAN' } | Enable-NetAdapter -Confirm:$false
        $res = 'ok'
      } elseif ($kind -eq 'network_reset') {
        Progress 'Resetting the network settings'
        & netsh.exe winsock reset | Out-Null
        & netsh.exe int ip reset | Out-Null
        $o.reboot_required = $true
        $res = 'ok'
      } elseif ($kind -eq 'install_drivers' -or $kind -eq 'install_windows_updates') {
        $sw = ($kind -eq 'install_windows_updates')
        if ($sw) { Progress 'Installing Windows updates (this can take a long time)' } else { Progress 'Installing drivers from Windows Update' }
        $w = & ([scriptblock]::Create($wuText)) (-not $sw) $sw
        if ($w.error) { $res = 'failed: ' + $w.error }
        else {
          $okN = @($w.installed | Where-Object { $_.ok }).Count
          $badN = @($w.installed | Where-Object { -not $_.ok }).Count
          $res = 'ok'
          if (-not @($w.installed).Count) { $res = 'ok (nothing to install)' }
          elseif ($badN) { $res = ('installed ' + $okN + ', failed ' + $badN) }
          if ($w.reboot_required) { $o.reboot_required = $true }
        }
      } elseif ($kind -eq 'vendor' -and $arg) {
        $vendorIds += $arg
        $res = $null
      }
    } catch { $res = 'failed: ' + $_.Exception.Message }
    if ($res) { $o.results += [ordered]@{ id = $t; result = $res } }
  }
  if ($vendorIds.Count) {
    Progress 'Installing maker drivers'
    $l = & ([scriptblock]::Create($lenText)) 'selected' $vendorIds $null $null
    foreach ($x in @($l.results)) { $o.results += [ordered]@{ id = ('vendor:' + $x.id); result = $x.result } }
    if ($l.error) { $o.results += [ordered]@{ id = 'vendor'; result = ('failed: ' + $l.error) } }
    if ($l.reboot_required) { $o.reboot_required = $true }
  }
  $o
}
$fixScanText = $fixScan.ToString()

$bgScript = {
  param($csharp, $bgFile, $heatTest, $diskPath, $installDrivers, $isAdmin, $wuScanText, $lenScanText, $stress, $stages)
  $ErrorActionPreference = 'SilentlyContinue'
  Add-Type -AssemblyName System.Windows.Forms
  # "Test again" from the ERP: only these tests (ram / heat / disk); the ERP keeps
  # every other result of the run. None given = the whole run.
  $only = @($stages | Where-Object { $_ })
  $all = ($only.Count -eq 0)
  $first = 'ram'
  if (-not $all) { $first = $only[0] }
  $bg = [ordered]@{ stage = $first; stage_progress = 0 }
  function Save {
    $tmp = $bgFile + '.tmp'
    ConvertTo-Json -InputObject $bg -Depth 6 -Compress | Set-Content -Path $tmp -Encoding UTF8
    Move-Item -Path $tmp -Destination $bgFile -Force
  }
  Save
  try { Add-Type -TypeDefinition $csharp -Language CSharp -ErrorAction Stop } catch {
    $msg = 'could not start the tests: ' + $_.Exception.Message
    $bg.ram = @{ error = $msg }; $bg.heat = @{ error = $msg }; $bg.disk = @{ error = $msg }; $bg.stage = 'done'; Save; return
  }

  # A customer's computer (Troubleshoot) skips the slow stress tests unless asked.
  if (-not $stress) {
    $bg.ram = @{ skipped = $true }; $bg.heat = @{ skipped = $true }; $bg.disk = @{ skipped_reason = 'not run in Troubleshoot' }
  } else {
  if ($all -or $only -contains 'ram') {
  # RAM: about 70% of the free memory, capped at 24 GB, for 4 minutes.
  $freeKb = [double](Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory
  $target = [long][math]::Min($freeKb * 1024 * 0.7, 24GB)
  [DbQc]::StartRam($target, 240)
  while ($null -eq [DbQc]::RamResult) { Start-Sleep -Seconds 2; $bg.stage_progress = [DbQc]::Progress; Save }
  $rr = [DbQc]::RamResult
  $bg.ram = [ordered]@{ tested_mb = $rr[0]; passes = $rr[1]; errors = $rr[2]; seconds = $rr[3]; error = [DbQc]::Error }
  }

  # Heat: every core at full load for 3 minutes; the speed held at the end
  # (as % of base clock) shows whether it slows itself down when hot.
  if ($all -or $only -contains 'heat') {
  $bg.stage = 'heat'; $bg.stage_progress = 0
  if (-not $heatTest) {
    $bg.heat = @{ skipped = $true }
  } else {
    $bg.heat = [ordered]@{ seconds = 180; on_ac = $null; samples = @() }
    $samples = New-Object System.Collections.ArrayList
    $onAc = $true
    [DbQc]::StartBurn()
    $sw = [Diagnostics.Stopwatch]::StartNew()
    while ($sw.Elapsed.TotalSeconds -lt 180) {
      Start-Sleep -Seconds 5
      $pi = Get-CimInstance Win32_PerfFormattedData_Counters_ProcessorInformation -Filter "Name='_Total'"
      $tz = @(Get-CimInstance Win32_PerfFormattedData_Counters_ThermalZoneInformation)
      $temp = $null
      if ($tz.Count) {
        $k = ($tz | ForEach-Object { [double]$_.HighPrecisionTemperature / 10 } | Measure-Object -Maximum).Maximum
        if ($k -gt 200) { $temp = [math]::Round($k - 273.15, 1) }
      }
      if ("$([System.Windows.Forms.SystemInformation]::PowerStatus.PowerLineStatus)" -ne 'Online') { $onAc = $false }
      $perf = $null; $util = $null
      if ($pi) { $perf = [double]$pi.PercentProcessorPerformance; $util = [double]$pi.PercentProcessorTime }
      [void]$samples.Add([ordered]@{ t = [int]$sw.Elapsed.TotalSeconds; perf = $perf; util = $util; temp_c = $temp })
      $bg.heat.samples = @($samples); $bg.heat.on_ac = $onAc
      $bg.stage_progress = [int]($sw.Elapsed.TotalSeconds * 100 / 180)
      Save
    }
    [DbQc]::StopBurn = $true
  }
  }

  if ($all -or $only -contains 'disk') {
  # Disk: 2 GB written and read back past the cache (less if the disk is nearly full).
  $bg.stage = 'disk'; $bg.stage_progress = 0; Save
  $free = [double](Get-PSDrive -Name ($env:SystemDrive.TrimEnd(':'))).Free
  $mb = 2048
  if ($free -lt 12GB) { $mb = 512 }
  if ($free -lt 3GB) {
    $bg.disk = @{ skipped_reason = 'less than 3 GB free on the system drive' }
  } else {
    [DbQc]::StartDisk($diskPath, $mb)
    while ($null -eq [DbQc]::DiskResult) { Start-Sleep -Seconds 2; $bg.stage_progress = [DbQc]::Progress; Save }
    $dr = [DbQc]::DiskResult
    $bg.disk = [ordered]@{ mb = $dr[0]; write_mbps = $dr[1]; read_mbps = $dr[2]; mismatches = $dr[3]; io_errors = $dr[4]; error = [DbQc]::Error }
  }
  }
  }
  if (-not $all) { $bg.stage = 'done'; $bg.stage_progress = 100; Save; return }
  # Windows Update: one search for everything pending. Drivers are installed
  # when the option is on; firmware / BIOS updates NEVER are (a BIOS flash on
  # the next restart must be a person's decision -- a power cut bricks the
  # board); Windows updates are only listed. Then Device Manager is re-read.
  $bg.stage = 'drivers'; $bg.stage_progress = 0; Save
  if (-not $isAdmin) {
    $bg.drivers = @{ skipped_reason = 'needs an Admin PowerShell' }
  } else {
    $bg.stage_progress = 10; Save
    $dv = & ([scriptblock]::Create($wuScanText)) $installDrivers
    if (-not $installDrivers) { $dv.install_skipped = 'switched off for this check' }
    $dv.remaining = @(Get-CimInstance Win32_PnPEntity | Where-Object { $_.ConfigManagerErrorCode -ne 0 -and $_.ConfigManagerErrorCode -ne 45 } |
      Select-Object -First 40 | ForEach-Object { [ordered]@{ name = "$($_.Name)"; class = "$($_.PNPClass)"; code = [int]$_.ConfigManagerErrorCode } })
    $dv.basic_display_after = @(Get-CimInstance Win32_VideoController | Where-Object { "$($_.Name)" -match 'Basic Display|Basic Render' }).Count -gt 0
    $dv.brightness_control_after = @(Get-CimInstance -Namespace root\wmi -ClassName WmiMonitorBrightness).Count -gt 0
    $bg.drivers = $dv
    # Lenovo: install the drivers/utilities Lenovo's catalog has for this
    # model (hotkeys, power & battery...) when driver installs are on; BIOS and
    # firmware are only listed, for the engineer to choose on the ERP screen.
    $bg.stage_progress = 80; Save
    $lmode = 'list'
    if ($installDrivers) { $lmode = 'drivers' }
    $bg.lenovo = & ([scriptblock]::Create($lenScanText)) $lmode @() $null $null
    if ($bg.lenovo.reboot_required) { $bg.drivers.reboot_required = $true }
  }
  $bg.stage = 'done'; $bg.stage_progress = 100; Save
}

$job = $null
if (-not $Reconnect) {
  Say ''
  if ($Stress) {
    Say '[3/3] Background tests running: RAM (4 min), heat (3 min), disk (1-2 min).'
    if ($HeatTest) { Say '  Keep the charger plugged in during the heat test.' }
  } else { Say '[3/3] Checking drivers and updates in the background...' }
  if ($isAdmin) { Say '  Then: Windows Update check (a few minutes, needs internet).' }
  $job = Start-Job -ScriptBlock $bgScript -ArgumentList $csharp, $bgFile, $HeatTest, $diskPath, $InstallDrivers, $isAdmin, $wuScanText, $lenScanText, $Stress, @()
}

function UsbNow {
  @(Q { Get-CimInstance Win32_PnPEntity -Filter "DeviceID LIKE 'USB\\VID%'" } | Where-Object { $_.DeviceID -notmatch '&MI_' -and $_.ConfigManagerErrorCode -ne 45 })
}
# Which port a device is in. A pen drive keeps the same ID (its serial) in every
# port, so ports are told apart by this, never by the ID alone.
function UsbPath($id) {
  $lp = Q { (Get-PnpDeviceProperty -InstanceId $id -KeyName 'DEVPKEY_Device_LocationPaths').Data | Select-Object -First 1 }
  if (-not $lp) { $lp = Q { (Get-PnpDeviceProperty -InstanceId $id -KeyName 'DEVPKEY_Device_LocationInfo').Data } }
  if (-not $lp) { $lp = $id }
  "$lp"
}
# What was plugged in at the start, by device AND port: the same pen drive moved
# to another port counts as a new port.
$baseline = @{}
foreach ($u in (UsbNow)) { $baseline[$u.DeviceID + '|' + (UsbPath $u.DeviceID)] = $true }
$paths = @{}
$lastCommand = ''
$lenJob = $null
# ($offJob is set where Microsoft 365 may start, before Collect.)
$fixJob = $null
$chrJob = $null
$updJob = $null
$aiJob = $null
$discharge = $null
$backup = $null
# Runs until the check is saved (410) or the code expires.
# Drive encryption off (stock QC only -- never on a customer's or a vendor's
# laptop: the ERP sets $Decrypt only for QC-for-entry runs). Windows 11 often
# switches it on by itself, and with a local account the recovery key is saved
# nowhere. Decrypting needs no key while Windows is running; it continues in
# the background (the QC row shows the progress).
function DriveEncryptionOff {
  if (-not $isAdmin) { return }
  $blv = Q { Get-BitLockerVolume -MountPoint $env:SystemDrive -ErrorAction Stop }
  if (-not $blv) { return }
  $vs = "$($blv.VolumeStatus)"
  Q { & reg.exe add 'HKLM\SYSTEM\CurrentControlSet\Control\BitLocker' /v PreventDeviceEncryption /t REG_DWORD /d 1 /f | Out-Null }
  if ($vs -eq 'FullyDecrypted' -or $vs -eq 'DecryptionInProgress') { return }
  Say '  Turning off drive encryption (BitLocker) - it finishes by itself in the background...'
  $err = $null
  try { Disable-BitLocker -MountPoint $env:SystemDrive -ErrorAction Stop | Out-Null } catch { $err = $_.Exception.Message }
  Start-Sleep -Seconds 3
  $now = "$((Q { Get-BitLockerVolume -MountPoint $env:SystemDrive -ErrorAction Stop }).VolumeStatus)"
  if ($now -ne 'DecryptionInProgress' -and $now -ne 'FullyDecrypted') {
    # Fallback: Windows' own command-line tool.
    $out = (& manage-bde.exe -off $env:SystemDrive 2>&1 | Out-String).Trim()
    Start-Sleep -Seconds 3
    $now = "$((Q { Get-BitLockerVolume -MountPoint $env:SystemDrive -ErrorAction Stop }).VolumeStatus)"
    if ($now -ne 'DecryptionInProgress' -and $now -ne 'FullyDecrypted') {
      $script:blOffError = ('' + $err + ' | manage-bde: ' + $out)
      if ($script:blOffError.Length -gt 400) { $script:blOffError = $script:blOffError.Substring(0, 400) }
      Say ('  Could not turn drive encryption off: ' + $script:blOffError) Yellow
    }
  }
}
if ($Decrypt) { DriveEncryptionOff }

$deadline = (Get-Date).AddMinutes(125)
$lastStage = ''

function Sweep {
  $methods = @(Q { Get-CimInstance -Namespace root\wmi -ClassName WmiMonitorBrightnessMethods }) | Select-Object -First 1
  if (-not $methods) { Say '  This screen does not allow brightness control from Windows.' Yellow; return }
  $was = (@(Q { Get-CimInstance -Namespace root\wmi -ClassName WmiMonitorBrightness }) | Select-Object -First 1).CurrentBrightness
  foreach ($level in 100, 70, 40, 10, 40, 70, 100) {
    Q { Invoke-CimMethod -InputObject $methods -MethodName WmiSetBrightness -Arguments @{ Timeout = [uint32]1; Brightness = [byte]$level } | Out-Null }
    Start-Sleep -Milliseconds 900
  }
  if ($null -ne $was) { Q { Invoke-CimMethod -InputObject $methods -MethodName WmiSetBrightness -Arguments @{ Timeout = [uint32]1; Brightness = [byte]$was } | Out-Null } }
}

$offNowInstalled = $offInstalled
$offNowBusy = $offBusy
try {
  while ((Get-Date) -lt $deadline) {
    $bgObj = Q { Get-Content $bgFile -Raw -ErrorAction Stop | ConvertFrom-Json }

    $usb = @()
    $present = @{}
    foreach ($u in (UsbNow)) {
      $present[$u.DeviceID] = $true
      if (-not $paths.ContainsKey($u.DeviceID)) { $paths[$u.DeviceID] = UsbPath $u.DeviceID }
      if ($baseline.ContainsKey($u.DeviceID + '|' + $paths[$u.DeviceID])) { continue }
      $usb += [ordered]@{ id = $u.DeviceID; name = "$($u.Name)"; path = $paths[$u.DeviceID] }
    }
    # Unplugged: forget its port, so plugging it into the next port is read again.
    foreach ($k in @($paths.Keys)) { if (-not $present.ContainsKey($k)) { $paths.Remove($k) } }
    $ps = [System.Windows.Forms.SystemInformation]::PowerStatus
    $onAc = ("$($ps.PowerLineStatus)" -eq 'Online')
    $pct = [int]([double]$ps.BatteryLifePercent * 100)
    $mons = @(Q { Get-CimInstance -Namespace root\wmi -ClassName WmiMonitorBasicDisplayParams } | Where-Object { $_.Active }).Count
    $lan = @(Q { Get-NetAdapter -Physical } | Where-Object { "$($_.PhysicalMediaType)" -match '802\.3' -and "$($_.Status)" -eq 'Up' }).Count -gt 0

    # Battery backup estimate from any 8+ minute stretch unplugged (not during the heat test).
    $stage = "$($bgObj.stage)"
    if ($r.battery -and -not $onAc -and $stage -ne 'heat') {
      if (-not $discharge) { $discharge = @{ t = Get-Date; p = $pct } }
      else {
        $mins = ((Get-Date) - $discharge.t).TotalMinutes
        $drop = $discharge.p - $pct
        if ($mins -ge 8 -and $drop -ge 2) { $backup = [ordered]@{ minutes = [math]::Round($mins, 1); percent_drop = $drop; hours = [math]::Round(100 * $mins / 60 / $drop, 1) } }
      }
    } else { $discharge = $null }
    if ($bgObj -and $backup) { $bgObj | Add-Member -NotePropertyName backup -NotePropertyValue $backup -Force }

    # Microsoft 365 installing in the background: say when it finishes, so the
    # review screen turns green without Check again. Once installed, stop asking.
    if (-not $offNowInstalled) {
      $offNowInstalled = OfficeInstalled
      $offNowBusy = $(if ($offNowInstalled) { $false } else { OfficeBusy })
    }
    $live = [ordered]@{ usb = $usb; monitors_active = $mons; ethernet_up = $lan; on_ac = $onAc; battery_percent = $pct; office = [ordered]@{ installed = $offNowInstalled; installing = $offNowBusy }; updates_installing = [bool]$updJob }
    $resp = Post ('/api/qc-agent/' + $Code + '/live') ([ordered]@{ live = $live; background = $bgObj; run = $RunId }) 1
    # The answer to a request typed on the pen drive (or in the ERP for this run).
    if ($resp -and $resp.notice -and "$($resp.notice.at)" -ne $lastNotice) {
      $lastNotice = "$($resp.notice.at)"
      Say ''
      Say ('  ' + $resp.notice.text) Cyan
      Say ''
    }

    if ($stage -ne $lastStage) {
      if ($stage -eq 'heat') { Say '  RAM test done. Heat test running...' }
      if ($stage -eq 'disk') { Say '  Disk test running...' }
      if ($stage -eq 'drivers') { Say '  Checking Windows Update...' }
      if ($stage -eq 'done') { Say '  All background tests done.' Green }
      $lastStage = $stage
    }
    if ($resp -and $resp.command -and "$($resp.command.at)" -ne $lastCommand) {
      $lastCommand = "$($resp.command.at)"
      # A step that fails must not stop Auto Check: say why, re-read, report back
      # (which also marks the request done, so a reconnect doesn't repeat it).
      try {
      if ($resp.command.name -eq 'brightness_sweep') { Say '  Changing brightness...'; Sweep }
      if ($resp.command.name -eq 'restart' -and $Mode -eq 'troubleshoot') { Restart-ForRun }
      if ($resp.command.name -eq 'lenovo_install' -and -not $lenJob) {
        Say '  Installing the Lenovo updates chosen in the ERP (keep the charger in)...'
        Ensure-Rejoin
        Say '  If it restarts by itself (BIOS update), sign in as DB: Auto Check comes back after 30 seconds.' Yellow
        $lenJob = Start-Job -ScriptBlock { param($t, $ids, $b, $c) & ([scriptblock]::Create($t)) 'selected' $ids $b $c } -ArgumentList $lenScanText, @($resp.command.ids), $Base, $Code
      }
      if ($resp.command.name -eq 'fix' -and -not $fixJob) {
        Say '  Running the fixes chosen in the ERP...'
        Ensure-Rejoin
        $fixJob = Start-Job -ScriptBlock { param($t, $ids, $b, $c, $w, $l) & ([scriptblock]::Create($t)) $ids $b $c $w $l } -ArgumentList $fixScanText, @($resp.command.ids), $Base, $Code, $wuScanText, $lenScanText
      }
      # A PowerShell fix written by Claude that a person READ AND APPROVED in the
      # ERP (2026-12-15). Runs once, from memory (never saved to disk), after a
      # restore point when System Protection is already on; stopped after 10
      # minutes; what it printed goes back to the ERP.
      if ($resp.command.name -eq 'ai_script' -and -not $aiJob) {
        $aiAsk = "$($resp.command.ask_id)"
        if (-not $isAdmin) {
          [void](Post ('/api/qc-agent/' + $Code + '/ask-result') ([ordered]@{ ask_id = $aiAsk; state = 'done'; ok = $false; output = ''; error = 'PowerShell is not running as Administrator, so the fix was not run.' }))
          Collect | Out-Null
          [void](Post ('/api/qc-agent/' + $Code + '/recheck') $holder.r)
        } else {
          Say '  Running the fix approved in the ERP...'
          $aiStart = Get-Date
          $aiJob = Start-Job -ScriptBlock {
            param($t)
            $ProgressPreference = 'SilentlyContinue'
            $rp = 'not made'
            try {
              $rk = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\SystemRestore'
              $had = (Get-ItemProperty $rk -ErrorAction SilentlyContinue).SystemRestorePointCreationFrequency
              Set-ItemProperty $rk -Name SystemRestorePointCreationFrequency -Value 0 -Type DWord -ErrorAction Stop
              try { Checkpoint-Computer -Description 'Before DB fix' -RestorePointType MODIFY_SETTINGS -ErrorAction Stop; $rp = 'made' } catch { $rp = 'not made (System Protection is off?)' }
              if ($null -eq $had) { Remove-ItemProperty $rk -Name SystemRestorePointCreationFrequency -ErrorAction SilentlyContinue } else { Set-ItemProperty $rk -Name SystemRestorePointCreationFrequency -Value $had -Type DWord }
            } catch { $rp = 'not made' }
            $out = ''
            $ok = $true
            $err = $null
            try { $out = (& ([scriptblock]::Create($t)) *>&1 | Out-String -Width 160) } catch { $ok = $false; $err = $_.Exception.Message }
            if ($out.Length -gt 5800) { $out = $out.Substring($out.Length - 5800) }
            [ordered]@{ ok = $ok; output = $out; restore_point = $rp; error = $err }
          } -ArgumentList ([string]$resp.command.script)
          [void](Post ('/api/qc-agent/' + $Code + '/ask-result') ([ordered]@{ ask_id = $aiAsk; state = 'running' }))
        }
      }
      if ($resp.command.name -eq 'recheck') {
        Say '  Checking again (asked from the ERP)...'
        # "Test again" (2026-12-19): run just these background tests again, and/or
        # open the test page for the hands-on checks picked in the ERP.
        $again = @($resp.command.stages | Where-Object { $_ -eq 'ram' -or $_ -eq 'heat' -or $_ -eq 'disk' })
        if ($again.Count -gt 0) {
          if ($job -and $job.State -eq 'Running') { Say '  The background tests are still running; the ERP shows their results when they finish.' Yellow }
          else {
            if ($job) { Q { Remove-Job $job -Force } }
            Say ('  Testing again: ' + ($again -join ', ') + '. Keep the charger plugged in.')
            $job = Start-Job -ScriptBlock $bgScript -ArgumentList $csharp, $bgFile, $HeatTest, $diskPath, $false, $isAdmin, $wuScanText, $lenScanText, $true, $again
          }
        }
        if ($resp.command.open_page) { Say '  Opening the test page for the checks picked in the ERP...'; OpenTestPage }
        # Windows Update first (it may install drivers), then re-read everything.
        $scan = $null
        if ($resp.command.scan_updates -and $isAdmin) {
          if ($resp.command.install_drivers) { Say '  Installing missing drivers from Windows Update (a few minutes)...' } else { Say '  Searching Windows Update again (1-2 minutes)...' }
          $scan = & $wuScan ([bool]$resp.command.install_drivers)
        }
        # The maker's own drivers too (Lenovo / HP / Dell catalog; never BIOS/firmware).
        $mk = $null
        if ($resp.command.maker -and $isAdmin) {
          Say ('  Checking the maker' + "'" + 's own drivers and installing missing ones (can take 5-15 minutes)...')
          $mk = & $lenScan 'drivers' $null $Base $Code
        }
        # Microsoft 365, when this check asked for it: a BACKGROUND job (10-20
        # minutes), so the laptop keeps reporting meanwhile; re-checked when done.
        # Office Deployment Tool from Microsoft + our settings; folder removed after.
        if ($resp.command.install_office -and $isAdmin -and -not $offJob) {
          Say '  Installing Microsoft 365 in the background (10-20 minutes, downloads from Microsoft). Keep this window open.'
          $offJob = Start-Job -ScriptBlock $offJobScript -ArgumentList $Base, ([string]$resp.command.install_office), (@($resp.command.office_apps) -join ',')
        }
        # Typed requests (2026-12-15): Google Chrome (only an installer signed by
        # Google) and Windows' own updates, both in the BACKGROUND so the laptop
        # keeps reporting; re-checked when each finishes. Nothing is left behind.
        if ($resp.command.install_chrome -and $isAdmin -and -not $chrJob) {
          Say '  Installing Google Chrome in the background...'
          $chrJob = Start-Job -ScriptBlock {
            $ProgressPreference = 'SilentlyContinue'
            try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}
            foreach ($cr in @($env:ProgramFiles, [Environment]::GetEnvironmentVariable('ProgramFiles(x86)'))) { if ($cr -and (Test-Path (Join-Path $cr 'Google\Chrome\Application\chrome.exe'))) { return 'already installed' } }
            $msiName = 'googlechromestandaloneenterprise64.msi'
            if (-not [Environment]::Is64BitOperatingSystem) { $msiName = 'googlechromestandaloneenterprise.msi' }
            $cm = Join-Path $env:TEMP 'dbchrome-setup.msi'
            $msg = 'failed'
            try {
              Invoke-WebRequest -Uri ('https://dl.google.com/dl/chrome/install/' + $msiName) -OutFile $cm -UseBasicParsing -ErrorAction Stop
              $sig = Get-AuthenticodeSignature -FilePath $cm
              if ("$($sig.Status)" -eq 'Valid' -and "$($sig.SignerCertificate.Subject)" -match 'Google') {
                $mp = Start-Process -FilePath 'msiexec.exe' -ArgumentList ('/i "' + $cm + '" /qn /norestart') -Wait -PassThru
                $msg = 'installer exit code ' + $mp.ExitCode
              } else { $msg = 'not signed by Google, so not installed' }
            } catch { $msg = 'failed: ' + $_.Exception.Message }
            Remove-Item $cm -Force -ErrorAction SilentlyContinue
            $msg
          }
        }
        if ($resp.command.install_updates -and $isAdmin -and -not $updJob) {
          Say '  Installing Windows updates in the background (30-60 minutes; keep it on the charger and online)...'
          $updJob = Start-Job -ScriptBlock { param($t) & ([scriptblock]::Create($t)) $false $true } -ArgumentList $wuScanText
        }
        # Activation with the key built into the BIOS.
        if ($resp.command.decrypt) { DriveEncryptionOff }
        if ($resp.command.activate -and $isAdmin) {
          Say '  Activating Windows...'
          & cscript.exe //nologo (Join-Path $env:SystemRoot 'System32\slmgr.vbs') /ato | Out-Null
        }
        Collect | Out-Null
        if ($script:blOffError -and $holder.r.bitlocker) { $holder.r.bitlocker.off_error = $script:blOffError }
        if ($scan) { $holder.r.windows_update_scan = $scan }
        if ($mk) { $holder.r.maker_scan = $mk }
        $rc = Post ('/api/qc-agent/' + $Code + '/recheck') $holder.r
        if ($rc -and $rc.ok) { Say '  Re-checked. The ERP screen updates in a moment.' Green; if ($holder.r.battery) { $r = $holder.r } }
      }
      } catch {
        Say ('  That step failed: ' + $_.Exception.Message + ' - Auto Check carries on.') Yellow
        try { Collect | Out-Null; [void](Post ('/api/qc-agent/' + $Code + '/recheck') $holder.r) } catch {}
      }
    }
    if ($resp -and $resp.stop) { break }
    # The Microsoft 365 install finished: re-read (the ERP row turns green or shows why not).
    if ($offJob -and $offJob.State -ne 'Running') {
      $om = @(Receive-Job $offJob) | Select-Object -Last 1
      Remove-Job $offJob -Force
      $offJob = $null
      Say ('  Microsoft 365 install finished (' + $om + '). The ERP screen updates in a moment.') Green
      Collect | Out-Null
      [void](Post ('/api/qc-agent/' + $Code + '/recheck') $holder.r)
    }
    if ($chrJob -and $chrJob.State -ne 'Running') {
      $cmsg = @(Receive-Job $chrJob) | Select-Object -Last 1
      Remove-Job $chrJob -Force
      $chrJob = $null
      Say ('  Google Chrome: ' + $cmsg) Green
      Collect | Out-Null
      [void](Post ('/api/qc-agent/' + $Code + '/recheck') $holder.r)
    }
    if ($updJob -and $updJob.State -ne 'Running') {
      $ur = @(Receive-Job $updJob) | Select-Object -Last 1
      Remove-Job $updJob -Force
      $updJob = $null
      $okN = @($ur.installed | Where-Object { $_.ok }).Count
      if ($ur.error) { Say ('  Windows updates: ' + $ur.error) Yellow } else { Say ('  Windows updates finished: ' + $okN + ' installed.') Green }
      if ($ur.reboot_required) { Say '  Restart the computer to finish the updates, then run the line again.' Yellow }
      Collect | Out-Null
      if ($ur) { $holder.r.windows_update_scan = $ur }
      [void](Post ('/api/qc-agent/' + $Code + '/recheck') $holder.r)
    }
    if ($aiJob -and ($aiJob.State -ne 'Running' -or ((Get-Date) - $aiStart).TotalMinutes -gt 10)) {
      $ar = $null
      if ($aiJob.State -eq 'Running') { Stop-Job $aiJob; $ar = [ordered]@{ ok = $false; output = ''; restore_point = ''; error = 'Stopped after 10 minutes.' } }
      else { $ar = @(Receive-Job $aiJob) | Select-Object -Last 1 }
      Remove-Job $aiJob -Force
      $aiJob = $null
      if (-not $ar) { $ar = [ordered]@{ ok = $false; output = ''; restore_point = ''; error = 'The fix returned nothing.' } }
      [void](Post ('/api/qc-agent/' + $Code + '/ask-result') ([ordered]@{ ask_id = $aiAsk; state = 'done'; ok = [bool]$ar.ok; output = ('' + $ar.output); restore_point = ('' + $ar.restore_point); error = $ar.error }))
      Collect | Out-Null
      [void](Post ('/api/qc-agent/' + $Code + '/recheck') $holder.r)
      Say '  The approved fix finished. The ERP shows what it printed.' Green
    }
    # Fixes finished: report them, then re-read the facts they changed.
    if ($fixJob -and $fixJob.State -ne 'Running') {
      $fr = @(Receive-Job $fixJob) | Select-Object -Last 1
      Remove-Job $fixJob -Force
      $fixJob = $null
      [void](Post ('/api/qc-agent/' + $Code + '/fix') ([ordered]@{ final = $fr }))
      Collect | Out-Null
      [void](Post ('/api/qc-agent/' + $Code + '/recheck') $holder.r)
      if ($fr -and $fr.reboot_required) { Say '  Fixes done. Restart the computer, run the line again, then press Check again.' Yellow }
      else { Say '  Fixes done. The ERP screen updates in a moment.' Green }
    }
    # A Lenovo install finished: report it, then re-read the facts it may have changed.
    if ($lenJob -and $lenJob.State -ne 'Running') {
      $lr = @(Receive-Job $lenJob) | Select-Object -Last 1
      Remove-Job $lenJob -Force
      $lenJob = $null
      [void](Post ('/api/qc-agent/' + $Code + '/lenovo') ([ordered]@{ final = $lr }))
      Collect | Out-Null
      [void](Post ('/api/qc-agent/' + $Code + '/recheck') $holder.r)
      if ($lr -and $lr.reboot_required) { Say '  Lenovo updates installed. Restart the laptop, run the line again, then press Check again.' Yellow }
      else { Say '  Lenovo updates done.' Green }
    }
    # No early exit once the page is finished: someone may go back to the USB
    # or charger step, and the review may take a while. It stops on save (410).
    Start-Sleep -Seconds 3
  }
} finally {
  Q { Stop-Job $job; Remove-Job $job -Force }
  Q { if ($offJob) { Remove-Job $offJob -Force } }
  Q { foreach ($j in @($chrJob, $updJob, $aiJob)) { if ($j) { Stop-Job $j; Remove-Job $j -Force } } }
  Q { Remove-Item $bgFile -Force }
  Q { Remove-Item ($bgFile + '.tmp') -Force }
  Q { Remove-Item $diskPath -Force }
}
Say ''
if ($resp -and $resp.saved) {
__CLEANUP__
}
if ($resp -and $resp.gone) { Say 'This check was saved in the ERP. You can close this window.' Green }
else { Say 'Auto Check stopped on this laptop. If the ERP still needs it, run the same line again to reconnect.' Yellow }
}
`

export function buildAgentScript(opts: { base: string; code: string; heatTest: boolean; installDrivers?: boolean; reconnect?: boolean; mode?: 'qc' | 'troubleshoot'; stress?: boolean; decrypt?: boolean; installChrome?: boolean; officeKind?: 'home' | 'business' | null }): string {
  const safeBase = opts.base.replace(/'/g, '')
  return SCRIPT
    .replace('__BASE__', safeBase)
    .replace(/__CODE__/g, opts.code)
    .replace('__HEAT__', opts.heatTest ? '$true' : '$false')
    .replace('__DRIVERS__', opts.installDrivers ? '$true' : '$false')
    .replace('__RECONNECT__', opts.reconnect ? '$true' : '$false')
    .replace('__DECRYPT__', opts.decrypt ? '$true' : '$false')
    .replace('__CHROME__', opts.installChrome ? '$true' : '$false')
    .replace('__OFFICE__', opts.officeKind === 'business' || opts.officeKind === 'home' ? opts.officeKind : '')
    .replace('__MODE__', opts.mode === 'troubleshoot' ? 'troubleshoot' : 'qc')
    .replace('__STRESS__', opts.stress === false ? '$false' : '$true')
    // Once saved in the ERP: remove what Auto Check / the pen drive left (lib/qc-agent/cleanup.ts).
    .replace('__CLEANUP__', () => buildCleanupPs())
    // Windows PowerShell 5.1 reads irm's text as-is; CRLF keeps here-strings happy.
    .replace(/\r?\n/g, '\r\n')
}

/**
 * The drivers step alone, for a pen-drive install where Auto Check was unticked
 * (served by app/q/drivers/route.ts): Windows Update drivers (never firmware),
 * then the maker's own catalog drivers (never BIOS) -- the same blocks Auto
 * Check uses, nothing reported anywhere, nothing left on disk.
 * `updates` (2026-12-13) also installs Windows' own updates in the same pass
 * (the pen drive's "set up without Auto Check"); `drivers: false` skips drivers.
 */
export function buildDriversScript(opts: { drivers?: boolean; updates?: boolean } = {}): string {
  const drivers = opts.drivers !== false
  const updates = !!opts.updates
  const cut = (from: string, to: string) => SCRIPT.slice(SCRIPT.indexOf(from), SCRIPT.indexOf(to))
  const blocks = cut('$lenScan = {', '$lenScanText = ') + cut('$wuScan = {', '$wuScanText = ')
  const what = [updates && 'Windows updates', drivers && 'drivers'].filter(Boolean).join(' and ')
  return ['& {',
    "$ErrorActionPreference = 'SilentlyContinue'",
    "$ProgressPreference = 'SilentlyContinue'",
    'try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}',
    blocks,
    '$mk = $null',
    `Write-Host '  Windows Update: ${what}${updates ? ' (can take 30-60 minutes - keep it on the charger and online)' : ''}...'`,
    `$wu = & $wuScan ${drivers ? '$true' : '$false'} ${updates ? '$true' : '$false'}`,
    "if ($wu.error) { Write-Host ('  Windows Update could not run: ' + $wu.error) -ForegroundColor Yellow }",
    "else { $okN = @($wu.installed | Where-Object { $_.ok }).Count; $badN = @($wu.installed | Where-Object { -not $_.ok }).Count; if (-not @($wu.installed).Count) { Write-Host '  Windows Update: nothing to install.' -ForegroundColor Green } else { Write-Host ('  Windows Update: ' + $okN + ' installed' + $(if ($badN) { ', ' + $badN + ' failed' } else { '' }) + '.') -ForegroundColor Green } }",
    ...(drivers ? [
      "Write-Host '  Maker drivers (HP / Lenovo / Dell)...'",
      "$mk = & $lenScan 'drivers' $null $null $null",
      "if ($mk.error) { Write-Host ('  Maker drivers: ' + $mk.error) } else { Write-Host ('  Maker drivers: ' + @($mk.results | Where-Object { $_.result -eq 'ok' }).Count + ' installed.') }",
    ] : []),
    "if ($wu.reboot_required -or ($mk -and $mk.reboot_required)) { Write-Host '  Restart the laptop to finish installing.' -ForegroundColor Yellow }",
    "Remove-Item ($env:SystemDrive + '\\dbqc_upd') -Recurse -Force",
    "Remove-Item ($env:SystemDrive + '\\dbqc_cat') -Recurse -Force",
    '}',
  ].join('\n').replace(/\r?\n/g, '\r\n')
}
