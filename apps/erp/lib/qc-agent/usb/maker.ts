// The pen-drive MAKER, run once per pen drive on a shop Windows PC:
//   irm https://erp.digitalbluez.com/q/usb-maker | iex     (Admin PowerShell)
//
// It builds a pen drive that installs Windows 10/11 Pro + Microsoft 365 +
// Chrome on any laptop and then starts Auto Check by itself:
//   1. asks for the pen drive's key (Settings -> Auto Check Pen Drives)
//   2. installs Microsoft's Windows ADK + WinPE add-on if missing (one time)
//   3. builds WinPE with PowerShell, WMI, storage and TPM support
//   4. takes ONLY the Pro edition from the Windows 11 (and optional 10) ISO
//      and splits it into 3.8 GB parts for FAT32
//   5. downloads Microsoft 365 (Office Deployment Tool) and Chrome's offline MSI
//   6. exports the shop Wi-Fi profile
//   7. lists USB disks only, asks to confirm by typing the size, formats and
//      copies everything.
// Downloads are cached in C:\DBPenDrive, so a second pen drive is quick.
//
// Windows PowerShell 5.1, ASCII, no backticks, no dollar-brace.

const MAKER = String.raw`
& {
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}
$Base = '__BASE__'
$Work = 'C:\DBPenDrive'
function Say($t, $c) { if (-not $c) { $c = 'White' }; Write-Host ('  ' + $t) -ForegroundColor $c }
function Ask($q) { return ('' + (Read-Host ('  ' + $q))).Trim() }
function Fetch($url, $out) { Invoke-WebRequest -Uri $url -OutFile $out -UseBasicParsing }
try { $host.UI.RawUI.WindowTitle = 'DB pen drive maker' } catch {}

Say ''
Say 'DB pen drive maker - Windows + Microsoft 365 + Chrome + Auto Check' Cyan
Say '-------------------------------------------------------------------' Cyan
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) { Say 'Run this in Terminal (Admin) / PowerShell (Admin).' Red; return }
New-Item -ItemType Directory -Force -Path $Work, (Join-Path $Work 'images'), (Join-Path $Work 'office') | Out-Null

# ---- 1. key ----
Say ''
Say 'Step 1 of 7 - the pen drive key' Cyan
$key = ''
while ($key -notmatch '^DBK-[A-Z2-9]{32}$') {
  $key = (Ask 'Paste the key from ERP Settings > Auto Check Pen Drives (DBK-...)').ToUpper()
}

# ---- 2. Windows ADK + WinPE add-on ----
Say ''
Say 'Step 2 of 7 - Microsoft Windows ADK (one time, about 4 GB)' Cyan
$pf86 = [Environment]::GetEnvironmentVariable('ProgramFiles(x86)')
$adk = Join-Path $pf86 'Windows Kits\10\Assessment and Deployment Kit'
$copype = Join-Path $adk 'Windows Preinstallation Environment\copype.cmd'
$setenv = Join-Path $adk 'Deployment Tools\DandISetEnv.bat'
if (-not (Test-Path $copype) -or -not (Test-Path $setenv)) {
  $winget = Get-Command winget -ErrorAction SilentlyContinue
  if ($winget) {
    Say 'Installing with winget...'
    & winget install --id Microsoft.WindowsADK -e --silent --accept-package-agreements --accept-source-agreements | Out-Null
    & winget install --id Microsoft.ADKPEAddon -e --silent --accept-package-agreements --accept-source-agreements | Out-Null
  }
  if (-not (Test-Path $copype)) {
    Say 'Downloading from Microsoft...'
    try {
      Fetch 'https://go.microsoft.com/fwlink/?linkid=2289980' (Join-Path $Work 'adksetup.exe')
      Fetch 'https://go.microsoft.com/fwlink/?linkid=2289981' (Join-Path $Work 'adkwinpesetup.exe')
      Start-Process (Join-Path $Work 'adksetup.exe') -ArgumentList '/quiet /norestart /features OptionId.DeploymentTools' -Wait
      Start-Process (Join-Path $Work 'adkwinpesetup.exe') -ArgumentList '/quiet /norestart /features OptionId.WindowsPreinstallationEnvironment' -Wait
    } catch {}
  }
  if (-not (Test-Path $copype)) {
    Say 'Could not install the Windows ADK by itself.' Red
    Say 'Install "Windows ADK" (Deployment Tools) and the "WinPE add-on" from' Yellow
    Say 'https://learn.microsoft.com/windows-hardware/get-started/adk-install , then run this line again.' Yellow
    return
  }
}
Say 'Windows ADK is installed.' Green

# ---- 3. WinPE ----
Say ''
Say 'Step 3 of 7 - building the boot system (WinPE)' Cyan
$pe = Join-Path $Work 'winpe'
$peReady = Join-Path $pe 'db-ready.txt'
if (-not (Test-Path $peReady)) {
  if (Test-Path $pe) { cmd.exe /c ('dism /Unmount-Image /MountDir:"' + (Join-Path $pe 'mount') + '" /Discard') | Out-Null; Remove-Item $pe -Recurse -Force }
  cmd.exe /c ('call "' + $setenv + '" && copype amd64 "' + $pe + '"') | Out-Null
  $wim = Join-Path $pe 'media\sources\boot.wim'
  $mnt = Join-Path $pe 'mount'
  if (-not (Test-Path $wim)) { Say 'copype failed - is the WinPE add-on installed?' Red; return }
  dism /Mount-Image ('/ImageFile:' + $wim) /Index:1 ('/MountDir:' + $mnt) | Out-Null
  $ocs = Join-Path $adk 'Windows Preinstallation Environment\amd64\WinPE_OCs'
  foreach ($oc in @('WinPE-WMI', 'WinPE-NetFX', 'WinPE-Scripting', 'WinPE-PowerShell', 'WinPE-StorageWMI', 'WinPE-DismCmdlets', 'WinPE-SecureStartup')) {
    Say ('  adding ' + $oc)
    dism ('/Image:' + $mnt) /Add-Package ('/PackagePath:' + (Join-Path $ocs ($oc + '.cab'))) | Out-Null
    $lp = Join-Path $ocs ('en-us\' + $oc + '_en-us.cab')
    if (Test-Path $lp) { dism ('/Image:' + $mnt) /Add-Package ('/PackagePath:' + $lp) | Out-Null }
  }
  $startnet = Join-Path $mnt 'Windows\System32\startnet.cmd'
  Fetch ($Base + '/q/usb-files/startnet.cmd') $startnet
  dism /Unmount-Image ('/MountDir:' + $mnt) /Commit | Out-Null
  if ($LASTEXITCODE -ne 0) { Say 'Saving WinPE failed.' Red; return }
  Set-Content $peReady 'ok'
}
Say 'Boot system ready.' Green

# ---- 4. Windows images (Pro only) ----
Say ''
Say 'Step 4 of 7 - Windows images' Cyan
function Add-Image($tag, $label, $required) {
  $first = Join-Path $Work ('images\' + $tag + '.swm')
  if (Test-Path $first) {
    $a = Ask ($label + ' is already prepared. Press Enter to keep it, or type NEW to replace it')
    if ($a.ToUpper() -ne 'NEW') { return $true }
    Remove-Item (Join-Path $Work ('images\' + $tag + '*.swm')) -Force
  }
  while ($true) {
    $hint = '(download it from microsoft.com/software-download)'
    if (-not $required) { $hint = '(Enter to skip)' }
    $iso = Ask ('Full path of the ' + $label + ' ISO file ' + $hint)
    $iso = $iso.Trim('"')
    if (-not $iso -and -not $required) { return $false }
    if (-not (Test-Path $iso)) { Say 'File not found.' Yellow; continue }
    $img = Mount-DiskImage -ImagePath $iso -PassThru
    $dl = ($img | Get-Volume).DriveLetter
    $src = $dl + ':\sources\install.wim'
    if (-not (Test-Path $src)) { $src = $dl + ':\sources\install.esd' }
    $idx = $null
    foreach ($im in (Get-WindowsImage -ImagePath $src)) { if ($im.ImageName -match '^Windows 1[01] Pro$') { $idx = $im.ImageIndex } }
    if (-not $idx) { Dismount-DiskImage -ImagePath $iso | Out-Null; Say 'No "Pro" edition in that ISO. Use the normal Windows ISO from microsoft.com.' Yellow; continue }
    Say ('Taking the Pro edition only (10-20 minutes)...')
    $tmp = Join-Path $Work ($tag + '.wim')
    if (Test-Path $tmp) { Remove-Item $tmp -Force }
    dism /Export-Image ('/SourceImageFile:' + $src) ('/SourceIndex:' + $idx) ('/DestinationImageFile:' + $tmp) /Compress:max /CheckIntegrity | Out-Null
    Dismount-DiskImage -ImagePath $iso | Out-Null
    dism /Split-Image ('/ImageFile:' + $tmp) ('/SWMFile:' + $first) /FileSize:3800 | Out-Null
    Remove-Item $tmp -Force
    if (Test-Path $first) { Say ($label + ' ready.') Green; return $true }
    Say 'Preparing the image failed.' Red
  }
}
$ok11 = Add-Image 'win11pro' 'Windows 11' $true
$ok10 = Add-Image 'win10pro' 'Windows 10' $false

# ---- 5. Microsoft 365 + Chrome ----
Say ''
Say 'Step 5 of 7 - Microsoft 365 and Chrome' Cyan
$off = Join-Path $Work 'office'
$kind = 'home'
$a = Ask 'Microsoft 365 for H = home users (Personal / Family) or B = business? (Enter = H)'
if ($a.ToUpper() -eq 'B') { $kind = 'business' }
Fetch ($Base + '/q/usb-files/office.xml?kind=' + $kind) (Join-Path $off 'office.xml')
if (-not (Test-Path (Join-Path $off 'setup.exe'))) { Fetch 'https://officecdn.microsoft.com/pr/wsus/setup.exe' (Join-Path $off 'setup.exe') }
$have = Get-ChildItem (Join-Path $off 'Office') -Recurse -ErrorAction SilentlyContinue | Measure-Object
$redo = ''
if ($have.Count -gt 0) { $redo = Ask 'Microsoft 365 files are already downloaded. Enter = keep, NEW = download again' }
if ($have.Count -eq 0 -or $redo.ToUpper() -eq 'NEW') {
  if (Test-Path (Join-Path $off 'Office')) { Remove-Item (Join-Path $off 'Office') -Recurse -Force }
  Say 'Downloading Microsoft 365 (about 3 GB)...'
  Start-Process (Join-Path $off 'setup.exe') -ArgumentList '/download office.xml' -WorkingDirectory $off -Wait
}
$chrome = Join-Path $Work 'chrome.msi'
if (-not (Test-Path $chrome)) { Say 'Downloading Chrome...'; Fetch 'https://dl.google.com/dl/chrome/install/googlechromestandaloneenterprise64.msi' $chrome }
foreach ($f in @('deploy.ps1', 'firstlogon.ps1', 'unattend.xml', 'chrome-assoc.xml')) { Fetch ($Base + '/q/usb-files/' + $f) (Join-Path $Work $f) }
Say 'Done.' Green

# ---- 6. shop Wi-Fi ----
Say ''
Say 'Step 6 of 7 - shop Wi-Fi (so each laptop gets internet by itself)' Cyan
$wifiOut = Join-Path $Work 'wifi.xml'
if (Test-Path $wifiOut) { Remove-Item $wifiOut -Force }
$ssid = ''
try { $m = (netsh wlan show interfaces) | Select-String '^\s+SSID\s+:\s+(.+)$'; if ($m) { $ssid = $m.Matches[0].Groups[1].Value.Trim() } } catch {}
$q = 'Wi-Fi network name to put on the pen drive (Enter = none)'
if ($ssid) { $q = 'Wi-Fi to put on the pen drive: Enter = "' + $ssid + '", or type another name, or N for none' }
$a = Ask $q
if ($a.ToUpper() -eq 'N') { $ssid = '' } elseif ($a) { $ssid = $a }
if ($ssid) {
  $tmpDir = Join-Path $Work 'wifi-export'
  if (Test-Path $tmpDir) { Remove-Item $tmpDir -Recurse -Force }
  New-Item -ItemType Directory -Path $tmpDir | Out-Null
  netsh wlan export profile ('name=' + $ssid) key=clear ('folder=' + $tmpDir) | Out-Null
  $x = Get-ChildItem $tmpDir -Filter *.xml | Select-Object -First 1
  if ($x) { Move-Item $x.FullName $wifiOut -Force; Say ('Wi-Fi "' + $ssid + '" added.') Green } else { Say 'That Wi-Fi is not saved on this PC - skipped. Laptops will need LAN or a phone hotspot.' Yellow }
  Remove-Item $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
}

# ---- 7. the pen drive ----
Say ''
Say 'Step 7 of 7 - the pen drive (32 GB or more, USB 3)' Cyan
$usbDisks = @(Get-Disk | Where-Object { $_.BusType -eq 'USB' } | Sort-Object Number)
if ($usbDisks.Count -eq 0) { Say 'No USB disk found. Plug in the pen drive and run this line again (downloads are kept).' Yellow; return }
foreach ($d in $usbDisks) { Say ('   ' + $d.Number + '  ' + $d.FriendlyName + '  ' + [math]::Round($d.Size / 1GB) + ' GB') }
$disk = $null
while (-not $disk) {
  $a = Ask 'Type the number of the pen drive'
  $disk = $usbDisks | Where-Object { ('' + $_.Number) -eq $a } | Select-Object -First 1
}
$gb = '' + [math]::Round($disk.Size / 1GB)
Say ('EVERYTHING ON "' + $disk.FriendlyName + '" WILL BE ERASED.') Red
$a = Ask ('To confirm, type its size: ' + $gb)
if ($a -ne $gb) { Say 'Not confirmed - nothing was changed.' Yellow; return }

Say 'Formatting...'
try { Clear-Disk -Number $disk.Number -RemoveData -RemoveOEM -Confirm:$false } catch {}
Initialize-Disk -Number $disk.Number -PartitionStyle MBR -ErrorAction SilentlyContinue
$size = [math]::Min($disk.Size - 8MB, 32GB - 8MB)
$part = New-Partition -DiskNumber $disk.Number -Size $size -IsActive -AssignDriveLetter
Format-Volume -Partition $part -FileSystem FAT32 -NewFileSystemLabel 'DBPENDRIVE' -Confirm:$false | Out-Null
$U = (Get-Partition -DiskNumber $disk.Number -PartitionNumber $part.PartitionNumber).DriveLetter + ':'
$bootsect = Join-Path $adk 'Deployment Tools\amd64\BCDBoot\bootsect.exe'
if (Test-Path $bootsect) { & $bootsect /nt60 $U /mbr | Out-Null }

Say 'Copying (10-20 minutes)...'
robocopy (Join-Path $pe 'media') ($U + '\') /E /NFL /NDL /NJH /NJS /NP | Out-Null
$D = $U + '\db'
New-Item -ItemType Directory -Force -Path $D, ($D + '\images'), ($D + '\drivers') | Out-Null
robocopy (Join-Path $Work 'images') ($D + '\images') *.swm /NFL /NDL /NJH /NJS /NP | Out-Null
robocopy $off ($D + '\office') /E /NFL /NDL /NJH /NJS /NP | Out-Null
foreach ($f in @('chrome.msi', 'deploy.ps1', 'firstlogon.ps1', 'unattend.xml', 'chrome-assoc.xml', 'wifi.xml')) {
  $p = Join-Path $Work $f
  if (Test-Path $p) { Copy-Item $p $D -Force }
}
# The key is written straight onto the pen drive, never kept on this PC.
Set-Content ($D + '\key.txt') $key -Encoding ASCII
Set-Content ($D + '\drivers\README.txt') 'Put storage drivers (.inf with their files, e.g. Intel RST / VMD) here if a laptop shows "No internal disk found".' -Encoding ASCII

Say ''
Say 'The pen drive is ready.' Green
Say 'On each laptop: plug it in, power on, press the boot-menu key (Lenovo / Dell F12, HP F9),' White
Say 'pick the USB pen drive, press 1 or 2, and remove the pen drive when it beeps.' White
Say 'It also works on laptops that already have Windows: open Terminal (Admin) and type the usual Auto Check line.' White
}
`

const safe = (base: string) => base.replace(/['"%^&|<>]/g, '')

export function buildMakerScript(base: string): string {
  return MAKER.replace('__BASE__', safe(base)).replace(/\r?\n/g, '\r\n')
}
