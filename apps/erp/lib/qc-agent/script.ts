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
# 'qc' (our own stock) or 'troubleshoot' (a customer's computer: diagnose first,
# change nothing until the technician presses Fix; no stress tests by default).
$Mode = '__MODE__'
$Stress = __STRESS__

function Say($text, $color) { if ($color) { Write-Host $text -ForegroundColor $color } else { Write-Host $text } }
function Q([scriptblock]$b) { try { & $b } catch { $null } }
function N($x) { if ($null -eq $x -or "$x" -eq '') { $null } else { [double]$x } }
function Post($path, $obj) {
  $json = ConvertTo-Json -InputObject $obj -Depth 8 -Compress
  $bytes = [Text.Encoding]::UTF8.GetBytes($json)
  try {
    Invoke-RestMethod -Uri ($Base + $path) -Method Post -Body $bytes -ContentType 'application/json; charset=utf-8' -TimeoutSec 30 -UseBasicParsing
  } catch {
    # 410: the engineer already saved this check (or the code expired) -- stop.
    $status = 0
    try { $status = [int]$_.Exception.Response.StatusCode } catch {}
    if ($status -eq 410) { return [pscustomobject]@{ stop = $true; gone = $true } }
    $msg = $_.Exception.Message
    try { $msg = (New-Object IO.StreamReader($_.Exception.Response.GetResponseStream())).ReadToEnd() } catch {}
    Say ('  Upload problem: ' + $msg) Yellow
    $null
  }
}

Clear-Host
Say '==============================================' Cyan
if ($Mode -eq 'troubleshoot') { Say ('  Digitalbluez - Troubleshoot   code ' + $Code) Cyan } else { Say ('  Digitalbluez ERP - Auto Check   code ' + $Code) Cyan }
Say '==============================================' Cyan
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if ($Mode -eq 'troubleshoot') {
  Say '  Diagnostics only. Nothing on this computer is changed until the technician presses Fix in the ERP.' Green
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
$r.system = [ordered]@{
  manufacturer = "$($cs.Manufacturer)".Trim(); model = "$($cs.Model)".Trim(); version = "$($csp.Version)".Trim()
  family = "$($cs.SystemFamily)".Trim(); pc_system_type = [int]$cs.PCSystemType
  chassis_types = @($encl.ChassisTypes | ForEach-Object { [int]$_ })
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
  }
})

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
  [ordered]@{ name = "$($_.Name)"; description = "$($_.InterfaceDescription)"; status = "$($_.Status)"; media = $media }
})
$wl = Q { (netsh wlan show networks mode=bssid) -join [Environment]::NewLine }
if ($wl -and $wl -match 'SSID') {
  $r.wifi_networks = ([regex]::Matches($wl, '(?m)^SSID \d+ :')).Count
  $sig = @([regex]::Matches($wl, 'Signal\s*:\s*(\d+)%') | ForEach-Object { [int]$_.Groups[1].Value })
  if ($sig.Count) { $r.wifi_best_signal = ($sig | Measure-Object -Maximum).Maximum }
} elseif (@($r.net | Where-Object { $_.media -eq 'wifi' }).Count) { $r.wifi_networks = 0 }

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
$r.windows_update = [ordered]@{ reboot_pending = (@($rbKeys | Where-Object { Test-Path $_ }).Count -gt 0) }
$r.problem_devices = @(Q { Get-CimInstance Win32_PnPEntity } | Where-Object { $_.ConfigManagerErrorCode -ne 0 -and $_.ConfigManagerErrorCode -ne 45 } |
  Select-Object -First 40 | ForEach-Object { [ordered]@{ name = "$($_.Name)"; class = "$($_.PNPClass)"; code = [int]$_.ConfigManagerErrorCode } })

$r.events = @(Q { Get-WinEvent -FilterHashtable @{ LogName = 'System'; Id = 41, 6008, 7, 51, 129, 153, 17, 18, 19, 47, 1001; StartTime = (Get-Date).AddDays(-90) } -MaxEvents 200 -ErrorAction Stop } |
  ForEach-Object { [ordered]@{ id = [int]$_.Id; provider = "$($_.ProviderName)"; time = $_.TimeCreated.ToString('s') } })

$ps = [System.Windows.Forms.SystemInformation]::PowerStatus
$r.power = [ordered]@{ on_ac = ("$($ps.PowerLineStatus)" -eq 'Online'); percent = [int]([double]$ps.BatteryLifePercent * 100) }
$holder.r = $r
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

# Lenovo updates, from Lenovo's own per-model catalog (the list Lenovo System
# Update reads): https://download.lenovo.com/catalog/<machine type>_Win10.xml.
# Each package says which hardware and BIOS it is for, how to tell it is
# already installed and how to install it silently. Nothing of Lenovo's is
# installed to read it. Modes:
#   list     - only work out what is available
#   drivers  - also install every available driver / utility (never BIOS/firmware)
#   selected - install exactly $pick (ids chosen on the ERP screen, may include
#              the BIOS, which goes last because Lenovo's flasher restarts the PC)
# Every download is checked against the descriptor's SHA-1 / SHA-256.
$lenScan = {
  param($mode, $pick, $base, $code)
  $ErrorActionPreference = 'SilentlyContinue'
  $o = [ordered]@{ mt = $null; catalog = $null; error = $null; bios = $null; packages = @(); results = @(); reboot_required = $false; state = 'done' }
  function Progress($text) {
    if (-not $base) { return }
    $body = [Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject ([ordered]@{ progress = $text; results = $o.results }) -Depth 5 -Compress))
    try { Invoke-RestMethod -Uri ($base + '/api/qc-agent/' + $code + '/lenovo') -Method Post -Body $body -ContentType 'application/json; charset=utf-8' -TimeoutSec 20 -UseBasicParsing | Out-Null } catch {}
  }
  try {
    $cs = Get-CimInstance Win32_ComputerSystem
    if ("$($cs.Manufacturer)" -notmatch 'LENOVO') { $o.error = 'not a Lenovo'; return $o }
    $model = "$($cs.Model)".Trim()
    if ($model.Length -lt 4) { $o.error = 'unknown machine type'; return $o }
    $mt = $model.Substring(0, 4).ToUpper()
    $o.mt = $mt
    $build = [int](Get-CimInstance Win32_OperatingSystem).BuildNumber
    $win = 'Win10'
    if ($build -ge 22000) { $win = 'Win11' }
    $is64 = [Environment]::Is64BitOperatingSystem
    $biosLevel = "$((Get-CimInstance Win32_BIOS).SMBIOSBIOSVersion)".Trim()
    $o.bios = $biosLevel
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $wc = New-Object Net.WebClient
    $wc.Encoding = [Text.Encoding]::UTF8
    $o.catalog = 'https://download.lenovo.com/catalog/' + $mt + '_' + $win + '.xml'
    $cat = [xml]($wc.DownloadString($o.catalog).TrimStart([char]0xFEFF))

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
    function LevelMatch($pats) { foreach ($p in $pats) { $re = '^' + ([regex]::Escape("$p")).Replace('\*', '.*'); if ($biosLevel -match $re) { return $true } }; return $false }
    $vb = @{ '1507' = 10240; '1511' = 10586; '1607' = 14393; '1703' = 15063; '1709' = 16299; '1803' = 17134; '1809' = 17763; '1903' = 18362; '1909' = 18363; '2004' = 19041 }
    function TitleFits($t) {
      if ($is64 -and $t -match '\[32\]') { return $false }
      if ((-not $is64) -and $t -match '\[64\]') { return $false }
      $m = [regex]::Match($t, '(\d{4}) (or earlier|or older|only|or later)', 'IgnoreCase')
      if ($m.Success -and $vb.ContainsKey($m.Groups[1].Value)) {
        $b = $vb[$m.Groups[1].Value]; $w = $m.Groups[2].Value.ToLower()
        if (($w -eq 'or earlier' -or $w -eq 'or older') -and $build -gt $b) { return $false }
        if ($w -eq 'only' -and $build -ne $b) { return $false }
        if ($w -eq 'or later' -and $build -lt $b) { return $false }
      }
      return $true
    }
    function InstallPkg($dx, $loc) {
      $root = $loc.Substring(0, $loc.LastIndexOf('/') + 1)
      $f = $dx.SelectSingleNode('/Package/Files/Installer/File')
      $name = "$($f.Name)".Trim()
      $crc = "$($f.CRC)".Trim().ToUpper()
      if (-not $name) { return 'no installer listed' }
      $dir = $env:SystemDrive + '\dbqc_len\' + "$($dx.Package.id)"
      New-Item -ItemType Directory -Force -Path $dir | Out-Null
      $exe = Join-Path $dir $name
      try { $wc.DownloadFile($root + $name, $exe) } catch { return 'download failed' }
      $alg = 'SHA256'
      if ($crc.Length -eq 40) { $alg = 'SHA1' }
      if (-not $crc -or (Get-FileHash -Path $exe -Algorithm $alg).Hash.ToUpper() -ne $crc) { Remove-Item $exe -Force; return 'checksum did not match - not installed' }
      $ext = "$($dx.SelectSingleNode('/Package/ExtractCommand').InnerText)".Replace('%PACKAGEPATH%', $dir).Trim()
      if ($ext) { $p1 = Start-Process -FilePath 'cmd.exe' -ArgumentList ('/c ' + $ext) -WorkingDirectory $dir -Wait -PassThru -WindowStyle Hidden }
      $ins = $dx.SelectSingleNode('/Package/Install')
      $cmd = "$($ins.SelectSingleNode('Cmdline').InnerText)".Replace('%PACKAGEPATH%', $dir).Trim()
      if (-not $cmd) { return 'no install command' }
      $rcs = @("$($ins.rc)".Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
      if (-not $rcs.Count) { $rcs = @('0') }
      $p2 = Start-Process -FilePath 'cmd.exe' -ArgumentList ('/c ' + $cmd) -WorkingDirectory $dir -Wait -PassThru -WindowStyle Hidden
      if ($rcs -contains "$($p2.ExitCode)") { return 'ok' }
      return ('installer returned ' + $p2.ExitCode)
    }

    $todo = @()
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
      if (-not (TitleFits $title)) { $item.reason = 'not for this Windows'; $o.packages += $item; continue }
      $deps = @($dx.SelectNodes('/Package/Dependencies/And/_Driver/HardwareID | /Package/Dependencies/And/_PnPID | /Package/Dependencies/And/Or/_PnPID | /Package/Dependencies/And/Or/_Driver/HardwareID | /Package/Dependencies/_PnPID | /Package/Dependencies/_Driver/HardwareID') | ForEach-Object { $_.InnerText.Trim() })
      $vers = @($dx.SelectNodes('/Package/DetectVersion/_PnPID') | ForEach-Object { $_.InnerText.Trim() })
      $levels = @($dx.SelectNodes('/Package/Dependencies/And/_Bios/Level | /Package/Dependencies/_Bios/Level') | ForEach-Object { $_.InnerText.Trim() })
      $present = $true
      if ($deps.Count) { $present = Present $deps } elseif ($vers.Count) { $present = Present $vers }
      if (-not $present) { $item.reason = 'hardware not in this laptop'; $o.packages += $item; continue }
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
      $want = $false
      if ($item.status -eq 'available') {
        if ($mode -eq 'drivers' -and $kind -eq 'driver') { $want = $true }
        if ($mode -eq 'selected' -and (@($pick) -contains $item.id)) { $want = $true }
      }
      if ($want) { $todo += ,@($item, $dx, $loc) }
    }

    # Drivers first, BIOS last (its flasher restarts the laptop).
    $ordered = @($todo | Where-Object { $_[0].kind -ne 'bios' }) + @($todo | Where-Object { $_[0].kind -eq 'bios' })
    foreach ($t in $ordered) {
      $item = $t[0]
      if ($item.kind -eq 'bios') {
        Add-Type -AssemblyName System.Windows.Forms
        $pw = [System.Windows.Forms.SystemInformation]::PowerStatus
        $pct = [int]([double]$pw.BatteryLifePercent * 100)
        if ("$($pw.PowerLineStatus)" -ne 'Online') { $o.results += [ordered]@{ id = $item.id; title = $item.title; result = 'not started: plug in the charger first' }; continue }
        if ($pct -lt 30) { $o.results += [ordered]@{ id = $item.id; title = $item.title; result = ('not started: battery at ' + $pct + '%, needs 30%') }; continue }
        $blv = Get-BitLockerVolume -MountPoint $env:SystemDrive -ErrorAction SilentlyContinue
        if ($blv -and "$($blv.ProtectionStatus)" -eq 'On') { Suspend-BitLocker -MountPoint $env:SystemDrive -RebootCount 1 | Out-Null }
        $o.results += [ordered]@{ id = $item.id; title = $item.title; result = 'flashing: the laptop restarts by itself - do not switch it off' }
        $o.state = 'bios'
        Progress 'Updating the BIOS. The laptop will restart by itself. Do not switch it off.'
        Start-Sleep -Seconds 6
      } else {
        Progress ('Installing ' + $item.title)
      }
      $res = InstallPkg $t[1] $t[2]
      if ($item.kind -ne 'bios' -or $res -ne 'ok') {
        $o.results = @($o.results | Where-Object { $_.id -ne $item.id })
        $o.results += [ordered]@{ id = $item.id; title = $item.title; result = $res }
      }
      $rb = "$($t[1].SelectSingleNode('/Package/Reboot').type)"
      if ($res -eq 'ok' -and $rb -ne '0') { $o.reboot_required = $true }
    }
    Remove-Item ($env:SystemDrive + '\dbqc_len') -Recurse -Force -ErrorAction SilentlyContinue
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
        if ($installSoftware) { if (-not $u.EulaAccepted) { try { $u.AcceptEula() } catch {} }; [void]$coll.Add($u) }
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
  param($csharp, $bgFile, $heatTest, $diskPath, $installDrivers, $isAdmin, $wuScanText, $lenScanText, $stress)
  $ErrorActionPreference = 'SilentlyContinue'
  Add-Type -AssemblyName System.Windows.Forms
  $bg = [ordered]@{ stage = 'ram'; stage_progress = 0 }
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
  # RAM: about 70% of the free memory, capped at 24 GB, for 4 minutes.
  $freeKb = [double](Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory
  $target = [long][math]::Min($freeKb * 1024 * 0.7, 24GB)
  [DbQc]::StartRam($target, 240)
  while ($null -eq [DbQc]::RamResult) { Start-Sleep -Seconds 2; $bg.stage_progress = [DbQc]::Progress; Save }
  $rr = [DbQc]::RamResult
  $bg.ram = [ordered]@{ tested_mb = $rr[0]; passes = $rr[1]; errors = $rr[2]; seconds = $rr[3]; error = [DbQc]::Error }

  # Heat: every core at full load for 3 minutes; the speed held at the end
  # (as % of base clock) shows whether it slows itself down when hot.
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
  $job = Start-Job -ScriptBlock $bgScript -ArgumentList $csharp, $bgFile, $HeatTest, $diskPath, $InstallDrivers, $isAdmin, $wuScanText, $lenScanText, $Stress
}

function UsbNow {
  @(Q { Get-CimInstance Win32_PnPEntity -Filter "DeviceID LIKE 'USB\\VID%'" } | Where-Object { $_.DeviceID -notmatch '&MI_' })
}
$baseline = @{}
foreach ($u in (UsbNow)) { $baseline[$u.DeviceID] = $true }
$paths = @{}
$lastCommand = ''
$lenJob = $null
$fixJob = $null
$discharge = $null
$backup = $null
# Runs until the check is saved (410) or the code expires (2 hours).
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

try {
  while ((Get-Date) -lt $deadline) {
    $bgObj = Q { Get-Content $bgFile -Raw -ErrorAction Stop | ConvertFrom-Json }

    $usb = @()
    foreach ($u in (UsbNow)) {
      if ($baseline.ContainsKey($u.DeviceID)) { continue }
      if (-not $paths.ContainsKey($u.DeviceID)) {
        $lp = Q { (Get-PnpDeviceProperty -InstanceId $u.DeviceID -KeyName 'DEVPKEY_Device_LocationPaths').Data | Select-Object -First 1 }
        if (-not $lp) { $lp = Q { (Get-PnpDeviceProperty -InstanceId $u.DeviceID -KeyName 'DEVPKEY_Device_LocationInfo').Data } }
        $paths[$u.DeviceID] = "$lp"
      }
      $usb += [ordered]@{ id = $u.DeviceID; name = "$($u.Name)"; path = $paths[$u.DeviceID] }
    }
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

    $live = [ordered]@{ usb = $usb; monitors_active = $mons; ethernet_up = $lan; on_ac = $onAc; battery_percent = $pct }
    $resp = Post ('/api/qc-agent/' + $Code + '/live') ([ordered]@{ live = $live; background = $bgObj })

    if ($stage -ne $lastStage) {
      if ($stage -eq 'heat') { Say '  RAM test done. Heat test running...' }
      if ($stage -eq 'disk') { Say '  Disk test running...' }
      if ($stage -eq 'drivers') { Say '  Checking Windows Update...' }
      if ($stage -eq 'done') { Say '  All background tests done.' Green }
      $lastStage = $stage
    }
    if ($resp -and $resp.command -and "$($resp.command.at)" -ne $lastCommand) {
      $lastCommand = "$($resp.command.at)"
      if ($resp.command.name -eq 'brightness_sweep') { Say '  Changing brightness...'; Sweep }
      if ($resp.command.name -eq 'lenovo_install' -and -not $lenJob) {
        Say '  Installing the Lenovo updates chosen in the ERP (keep the charger in)...'
        $lenJob = Start-Job -ScriptBlock { param($t, $ids, $b, $c) & ([scriptblock]::Create($t)) 'selected' $ids $b $c } -ArgumentList $lenScanText, @($resp.command.ids), $Base, $Code
      }
      if ($resp.command.name -eq 'fix' -and -not $fixJob) {
        Say '  Running the fixes chosen in the ERP...'
        $fixJob = Start-Job -ScriptBlock { param($t, $ids, $b, $c, $w, $l) & ([scriptblock]::Create($t)) $ids $b $c $w $l } -ArgumentList $fixScanText, @($resp.command.ids), $Base, $Code, $wuScanText, $lenScanText
      }
      if ($resp.command.name -eq 'recheck') {
        Say '  Checking again (asked from the ERP)...'
        # Windows Update first (it may install drivers), then re-read everything.
        $scan = $null
        if ($resp.command.scan_updates -and $isAdmin) {
          if ($resp.command.install_drivers) { Say '  Installing missing drivers from Windows Update (a few minutes)...' } else { Say '  Searching Windows Update again (1-2 minutes)...' }
          $scan = & $wuScan ([bool]$resp.command.install_drivers)
        }
        Collect | Out-Null
        if ($scan) { $holder.r.windows_update_scan = $scan }
        $rc = Post ('/api/qc-agent/' + $Code + '/recheck') $holder.r
        if ($rc -and $rc.ok) { Say '  Re-checked. The ERP screen updates in a moment.' Green; if ($holder.r.battery) { $r = $holder.r } }
      }
    }
    if ($resp -and $resp.stop) { break }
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
  Q { Remove-Item $bgFile -Force }
  Q { Remove-Item ($bgFile + '.tmp') -Force }
  Q { Remove-Item $diskPath -Force }
}
Say ''
if ($resp -and $resp.gone) { Say 'This check was saved in the ERP. You can close this window.' Green }
else { Say 'Auto Check stopped on this laptop. If the ERP still needs it, run the same line again to reconnect.' Yellow }
}
`

export function buildAgentScript(opts: { base: string; code: string; heatTest: boolean; installDrivers?: boolean; reconnect?: boolean; mode?: 'qc' | 'troubleshoot'; stress?: boolean }): string {
  const safeBase = opts.base.replace(/'/g, '')
  return SCRIPT
    .replace('__BASE__', safeBase)
    .replace(/__CODE__/g, opts.code)
    .replace('__HEAT__', opts.heatTest ? '$true' : '$false')
    .replace('__DRIVERS__', opts.installDrivers ? '$true' : '$false')
    .replace('__RECONNECT__', opts.reconnect ? '$true' : '$false')
    .replace('__MODE__', opts.mode === 'troubleshoot' ? 'troubleshoot' : 'qc')
    .replace('__STRESS__', opts.stress === false ? '$false' : '$true')
    // Windows PowerShell 5.1 reads irm's text as-is; CRLF keeps here-strings happy.
    .replace(/\r?\n/g, '\r\n')
}
