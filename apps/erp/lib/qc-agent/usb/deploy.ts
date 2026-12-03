// deploy.ps1 -- runs from the DB install pen drive inside WinPE (started by
// startnet.cmd). It shows the laptop, the disk and the suggested Windows,
// waits for ONE keypress (1 = Windows 11 Pro, 2 = Windows 10 Pro, N = cancel),
// then erases the internal disk, copies everything it needs to that disk,
// beeps "remove the pen drive" and installs from the laptop's own disk, so one
// pen drive can move on to the next laptop after ~3-4 minutes.
//
// Nothing is ever erased without that keypress. Windows PowerShell 5.1 (WinPE
// with the PowerShell component), ASCII, no backticks, no dollar-brace.

const DEPLOY = String.raw`
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
$db = $PSScriptRoot
$usb = Split-Path $db -Qualifier

function Say($t, $c) { if (-not $c) { $c = 'White' }; Write-Host ('  ' + $t) -ForegroundColor $c }
function Beep3 { for ($i = 0; $i -lt 3; $i++) { try { [console]::Beep(1200, 350) } catch {}; Start-Sleep -Milliseconds 150 } }
function Stop-Here($msg) {
  Say ''
  Say $msg Red
  Say 'Fix it, then restart this laptop from the pen drive. Press Enter to restart.' Yellow
  [void](Read-Host)
  wpeutil reboot
  exit
}

Clear-Host
Say ''
Say 'DB pen drive - install Windows' Cyan
Say '-----------------------------' Cyan

# Storage drivers some newer laptops need (Intel RST / VMD) -- put .inf files in db\drivers.
if (Test-Path (Join-Path $db 'drivers')) {
  Get-ChildItem (Join-Path $db 'drivers') -Recurse -Filter *.inf -ErrorAction SilentlyContinue | ForEach-Object { drvload $_.FullName | Out-Null }
}

$cs = Get-CimInstance Win32_ComputerSystem
$bios = Get-CimInstance Win32_BIOS
$model = ('' + $cs.Manufacturer + ' ' + $cs.Model).Trim()
try { $prod = Get-CimInstance Win32_ComputerSystemProduct; if ($cs.Manufacturer -match 'LENOVO' -and $prod.Version) { $model = 'Lenovo ' + $prod.Version + ' (' + $cs.Model + ')' } } catch {}
$serial = ('' + $bios.SerialNumber).Trim()

$fw = 2
try { $fw = (Get-ItemProperty 'HKLM:\System\CurrentControlSet\Control').PEFirmwareType } catch {}
$uefi = ($fw -eq 2)

$tpm2 = $false
try { $t = Get-CimInstance -Namespace 'root\cimv2\Security\MicrosoftTpm' -ClassName Win32_Tpm -ErrorAction Stop; if (('' + $t.SpecVersion) -match '^2\.0') { $tpm2 = $true } } catch {}

$cpu = ('' + (Get-CimInstance Win32_Processor | Select-Object -First 1).Name).Trim()
$cpuOk = $false
if ($cpu -match 'Core\(TM\) Ultra|Core Ultra') { $cpuOk = $true }
elseif ($cpu -match 'i[3579]-(\d{4,5})') {
  $n = $Matches[1]
  if ($n.Length -eq 5) { $cpuOk = $true }
  elseif ($n.Substring(0, 1) -eq '1') { $cpuOk = $true }
  elseif ([int]$n.Substring(0, 1) -ge 8) { $cpuOk = $true }
}
elseif ($cpu -match 'Ryzen\s+\d\s+(?:PRO\s+)?(\d)\d{3}') { if ([int]$Matches[1] -ge 2) { $cpuOk = $true } }

$have11 = Test-Path (Join-Path $db 'images\win11pro.swm')
$have10 = Test-Path (Join-Path $db 'images\win10pro.swm')
if (-not $have11 -and -not $have10) { Stop-Here 'No Windows image on the pen drive (db\images). Make the pen drive again.' }

# The internal disk: not the pen drive, not a virtual disk, big enough for Windows.
$disks = @()
while ($disks.Count -eq 0) {
  $disks = @(Get-Disk | Where-Object { $_.BusType -ne 'USB' -and $_.BusType -ne 'File Backed Virtual' -and $_.Size -gt 60GB } | Sort-Object Number)
  if ($disks.Count -eq 0) {
    Say ''
    Say 'No internal disk found.' Red
    Say 'Newer Intel laptops: in the BIOS set storage to AHCI (not RAID / RST / VMD),' Yellow
    Say 'or put the Intel RST driver (.inf files) in db\drivers on the pen drive.' Yellow
    $a = Read-Host '  Press Enter to look again, or type R to restart'
    if (('' + $a).Trim().ToUpper() -eq 'R') { wpeutil reboot; exit }
    if (Test-Path (Join-Path $db 'drivers')) { Get-ChildItem (Join-Path $db 'drivers') -Recurse -Filter *.inf -ErrorAction SilentlyContinue | ForEach-Object { drvload $_.FullName | Out-Null } }
  }
}
$disk = $disks[0]
if ($disks.Count -gt 1) {
  Say ''
  Say 'This laptop has more than one internal disk:' Yellow
  foreach ($d in $disks) { Say ('   ' + $d.Number + '  ' + $d.FriendlyName + '  ' + [math]::Round($d.Size / 1GB) + ' GB  (' + $d.BusType + ')') }
  $disk = $null
  while (-not $disk) {
    $a = ('' + (Read-Host '  Type the number of the disk to install Windows on')).Trim()
    $disk = $disks | Where-Object { ('' + $_.Number) -eq $a } | Select-Object -First 1
  }
}

$suggest = '10'
$why = @()
if (-not $uefi) { $why += 'legacy BIOS mode' }
if (-not $tpm2) { $why += 'no TPM 2.0' }
if (-not $cpuOk) { $why += 'CPU not on the Windows 11 list' }
if ($why.Count -eq 0) { $suggest = '11' }
if (-not $have10) { $suggest = '11' }
if (-not $have11) { $suggest = '10' }

Say ''
Say ('Laptop : ' + $model)
Say ('Serial : ' + $serial)
Say ('CPU    : ' + $cpu)
Say ('Disk   : ' + $disk.FriendlyName + ', ' + [math]::Round($disk.Size / 1GB) + ' GB')
if ($suggest -eq '11') { Say 'Suggested: Windows 11 Pro' Green } else { Say ('Suggested: Windows 10 Pro (' + ($why -join ', ') + ')') Green }
Say ''
Say 'THIS ERASES EVERYTHING ON THAT DISK.' Red
$opts = @()
if ($have11) { $opts += '1 = Windows 11 Pro' }
if ($have10) { $opts += '2 = Windows 10 Pro' }
$opts += 'N = cancel'
Say ($opts -join '     ') Yellow
$choice = $null
while (-not $choice) {
  $a = ('' + (Read-Host '  Your choice')).Trim().ToUpper()
  if ($a -eq '1' -and $have11) { $choice = 'win11pro' }
  elseif ($a -eq '2' -and $have10) { $choice = 'win10pro' }
  elseif ($a -eq 'N') { Say 'Cancelled - nothing was changed. Restarting.' Yellow; Start-Sleep 3; wpeutil reboot; exit }
}

# Drive letters for the new partitions -- never the pen drive's own letter.
$sys = 'S'; $win = 'W'
if ($usb -eq 'S:') { $sys = 'R' }
if ($usb -eq 'W:') { $win = 'V' }

Say ''
Say 'Preparing the disk...' Cyan
$dp = Join-Path $env:TEMP 'dbdisk.txt'
if ($uefi) {
  $lines = @('select disk ' + $disk.Number, 'clean', 'convert gpt',
    'create partition efi size=260', 'format quick fs=fat32 label=System', ('assign letter=' + $sys),
    'create partition msr size=16',
    'create partition primary', 'format quick fs=ntfs label=Windows', ('assign letter=' + $win), 'exit')
} else {
  $lines = @('select disk ' + $disk.Number, 'clean', 'convert mbr',
    'create partition primary size=500', 'format quick fs=ntfs label=System', 'active', ('assign letter=' + $sys),
    'create partition primary', 'format quick fs=ntfs label=Windows', ('assign letter=' + $win), 'exit')
}
Set-Content -Path $dp -Value $lines -Encoding ASCII
diskpart /s $dp | Out-Null
if (-not (Test-Path ($win + ':\'))) { Stop-Here 'Could not prepare the disk (diskpart failed).' }

Say 'Copying Windows, Office and Chrome to the laptop (3-4 minutes)...' Cyan
$S = $win + ':\DBSetup'
New-Item -ItemType Directory -Force -Path (Join-Path $S 'images') | Out-Null
robocopy (Join-Path $db 'images') (Join-Path $S 'images') ($choice + '*.swm') /NFL /NDL /NJH /NJS /NP | Out-Null
if (Test-Path (Join-Path $db 'office')) { robocopy (Join-Path $db 'office') (Join-Path $S 'office') /E /NFL /NDL /NJH /NJS /NP | Out-Null }
foreach ($f in @('chrome.msi', 'firstlogon.ps1', 'unattend.xml', 'chrome-assoc.xml', 'wifi.xml', 'key.txt')) {
  $p = Join-Path $db $f
  if (Test-Path $p) { Copy-Item $p $S -Force }
}
if (-not (Test-Path (Join-Path $S ('images\' + $choice + '.swm')))) { Stop-Here 'Copying from the pen drive failed. Try another USB port, or make the pen drive again.' }

Beep3
Say ''
Say '==============================================' Green
Say '   REMOVE THE PEN DRIVE NOW - it can go to the   ' Green
Say '   next laptop. This one carries on by itself.   ' Green
Say '==============================================' Green
Say ''

Say 'Installing Windows (5-10 minutes)...' Cyan
$img = Join-Path $S ('images\' + $choice + '.swm')
$swm = Join-Path $S ('images\' + $choice + '*.swm')
dism /Apply-Image ('/ImageFile:' + $img) ('/SWMFile:' + $swm) /Index:1 ('/ApplyDir:' + $win + ':\') | Out-Null
if ($LASTEXITCODE -ne 0) { Stop-Here ('Installing Windows failed (DISM error ' + $LASTEXITCODE + ').') }

New-Item -ItemType Directory -Force -Path ($win + ':\Windows\Panther') | Out-Null
Copy-Item (Join-Path $S 'unattend.xml') ($win + ':\Windows\Panther\unattend.xml') -Force
$fwArg = 'UEFI'
if (-not $uefi) { $fwArg = 'BIOS' }
bcdboot ($win + ':\Windows') /s ($sys + ':') /f $fwArg | Out-Null
if ($LASTEXITCODE -ne 0) { Stop-Here 'Could not make the disk bootable (bcdboot failed).' }
Remove-Item (Join-Path $S 'images') -Recurse -Force -ErrorAction SilentlyContinue

Say ''
Say 'Done. Restarting into Windows - setup finishes by itself (Office, Chrome, then Auto Check).' Green
Start-Sleep 5
wpeutil reboot
`

export function buildDeployScript(): string {
  return DEPLOY.replace(/\r?\n/g, '\r\n')
}
