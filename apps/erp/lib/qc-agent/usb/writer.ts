// The scripts behind "New Entry -> Make Pen Drive". The ERP page shows one
// line; the person pastes it in Terminal (Mac) or PowerShell (Windows):
//   curl -fsSL https://erp.digitalbluez.com/q/pendrive/<ticket>/mac | bash
//   irm https://erp.digitalbluez.com/q/pendrive/<ticket>/win | iex
// The ticket is used once (app/q/pendrive/[ticket]/[os]/route.ts); the script it
// returns carries this pen drive's key and signed download links. It:
//   1. lists USB disks only and asks to confirm by typing the size,
//   2. erases the pen drive as FAT32 (UEFI-bootable),
//   3. downloads the office server's bundle (boot files, Windows 11/10 Pro
//      images, Chrome, the Office installer) -- over Tailscale when it can,
//      else through db.digitalbluez.com -- resuming if the line drops,
//   4. adds the small per-pen-drive files (scripts, key, shop Wi-Fi) and ejects.
// A web page is not allowed to erase or write a USB disk, hence the one line.
//
// Mac: bash 3.2 + built-in tools only. Windows: PowerShell 5.1 + the curl.exe
// every Windows 10/11 has. ASCII, no backticks, no dollar-brace.

export interface WriterInput {
  erp: string
  key: string
  bases: { public: string; tailscale: string }
  officeKind: 'home' | 'business'
  wifiXml: string | null
}

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64')
const q = (s: string) => s.replace(/'/g, '')

const SMALL_FILES = ['deploy.cmd', 'firstlogon.ps1', 'unattend.xml', 'chrome-assoc.xml']

const MAC = String.raw`#!/bin/bash
# DB pen drive writer (Mac)
KEY='__KEY__'
TS='__TS__'
PUB='__PUB__'
ERP='__ERP__'
OFFICE='__OFFICE__'
WIFI_B64='__WIFI__'
say() { printf '  %s\n' "$*"; }
die() { printf '\n  \033[31m%s\033[0m\n\n' "$*"; exit 1; }
echo
say 'DB pen drive - Windows 11/10 Pro + Chrome + Microsoft 365 + Auto Check'
say '-----------------------------------------------------------------------'
echo
say 'USB disks on this Mac:'
DISKS=$(diskutil list external physical 2>/dev/null | sed -n 's|^/dev/\(disk[0-9]*\) (external, physical):.*|\1|p')
[ -n "$DISKS" ] || die 'No USB pen drive found. Plug it in and run the same line again (click Make Pen Drive again if it says the line was used).'
for d in $DISKS; do
  NAME=$(diskutil info "$d" | sed -n 's/^ *Device \/ Media Name: *//p')
  SIZE=$(diskutil info "$d" | sed -n 's/^ *Disk Size: *\([0-9.]* [A-Z]B\).*/\1/p')
  say "   $d   $NAME   $SIZE"
done
echo
D=''
while [ -z "$D" ]; do
  printf '  Type the disk to use (e.g. %s): ' "$(echo $DISKS | awk '{print $1}')"
  read -r A < /dev/tty
  A=$(echo "$A" | sed 's|/dev/||')
  for d in $DISKS; do [ "$d" = "$A" ] && D=$d; done
done
BYTES=$(diskutil info "$D" | sed -n 's/^ *Disk Size:.*(\([0-9]*\) Bytes).*/\1/p')
GB=$(( (BYTES + 500000000) / 1000000000 ))
[ "$GB" -ge 15 ] || die "That pen drive is $GB GB - it needs 16 GB or more."
printf '\n  \033[31mEVERYTHING ON %s WILL BE ERASED.\033[0m\n' "$D"
printf '  To confirm, type its size in GB (%s): ' "$GB"
read -r A < /dev/tty
[ "$A" = "$GB" ] || die 'Not confirmed - nothing was changed.'

say 'Erasing...'
diskutil eraseDisk FAT32 DBPENDRIVE MBRFormat "/dev/$D" >/dev/null || die 'Could not erase the pen drive.'
V=/Volumes/DBPENDRIVE
for i in 1 2 3 4 5 6 7 8 9 10; do [ -d "$V" ] && break; sleep 1; done
[ -d "$V" ] || die 'The pen drive did not come back after erasing. Unplug it, plug it in and try again.'
mdutil -i off "$V" >/dev/null 2>&1; touch "$V/.metadata_never_index"

BASE="$PUB"
if curl -fs -m 4 -o /dev/null "$TS/manifest.txt"; then BASE="$TS"; say 'Downloading over Tailscale (fast).'; else say 'Downloading over the internet.'; fi
curl -fsSL --retry 5 -o /tmp/dbpen-manifest.txt "$BASE/manifest.txt" || die 'Could not reach the office server. Check the internet and try again (click Make Pen Drive for a new line).'
TOTAL=$(awk '/^[0-9]/ {s+=$1} END {printf "%.1f", s/1e9}' /tmp/dbpen-manifest.txt)
N=$(grep -c '^[0-9]' /tmp/dbpen-manifest.txt)
say "Copying $N files, $TOTAL GB. This takes a while - leave this window open."
I=0
grep '^[0-9]' /tmp/dbpen-manifest.txt | while read -r SZ P; do
  I=$((I + 1))
  mkdir -p "$V/$(dirname "$P")"
  say "[$I/$N] $P"
  for TRY in 1 2 3 4 5; do
    curl -fL --retry 5 --retry-delay 3 -C - -# -o "$V/$P" "$BASE/$P" < /dev/null && break
    sleep 3
  done
  HAVE=$(stat -f %z "$V/$P" 2>/dev/null || echo 0)
  [ "$HAVE" = "$SZ" ] || { echo "BAD $P" >> /tmp/dbpen-bad.txt; }
done
if [ -s /tmp/dbpen-bad.txt ]; then rm -f /tmp/dbpen-bad.txt; die 'Some files did not copy completely. Run Make Pen Drive again.'; fi

mkdir -p "$V/db/office" "$V/db/drivers"
for f in __SMALL__; do curl -fsSL --retry 5 -o "$V/db/$f" "$ERP/q/usb-files/$f" || die "Could not get $f from the ERP."; done
curl -fsSL --retry 5 -o "$V/db/office/office.xml" "$ERP/q/usb-files/office.xml?kind=$OFFICE" || die 'Could not get office.xml.'
printf '%s\r\n' "$KEY" > "$V/db/key.txt"
[ -n "$WIFI_B64" ] && echo "$WIFI_B64" | base64 -D > "$V/db/wifi.xml"
printf 'Put storage drivers (.inf with their files, e.g. Intel RST / VMD) here if a laptop says "No internal disk found".\r\n' > "$V/db/drivers/README.txt"
rm -f /tmp/dbpen-manifest.txt
dot_clean -m "$V" >/dev/null 2>&1
rm -rf "$V/.fseventsd" "$V/.Spotlight-V100" "$V/.Trashes" >/dev/null 2>&1
sync
diskutil eject "/dev/$D" >/dev/null 2>&1
echo
printf '  \033[32mThe pen drive is ready - you can unplug it.\033[0m\n'
say 'On each laptop: plug it in, power on, press the boot-menu key (Lenovo / Dell F12, HP F9),'
say 'pick the pen drive, press 1 or 2, and pull the pen drive out when it beeps.'
echo
`

const WIN = String.raw`
& {
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}
$Key = '__KEY__'
$TS = '__TS__'
$PUB = '__PUB__'
$ERP = '__ERP__'
$Office = '__OFFICE__'
$WifiB64 = '__WIFI__'
function Say($t, $c) { if (-not $c) { $c = 'White' }; Write-Host ('  ' + $t) -ForegroundColor $c }
try { $host.UI.RawUI.WindowTitle = 'DB pen drive' } catch {}
Say ''
Say 'DB pen drive - Windows 11/10 Pro + Chrome + Microsoft 365 + Auto Check' Cyan
Say '-----------------------------------------------------------------------' Cyan
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) { Say 'Run this in Terminal (Admin) / PowerShell (Admin). Click Make Pen Drive again for a new line.' Red; return }
$curl = Join-Path $env:SystemRoot 'System32\curl.exe'
if (-not (Test-Path $curl)) { Say 'This Windows is too old (no curl.exe). Use Windows 10 1803 or newer, or a Mac.' Red; return }

$usb = @(Get-Disk | Where-Object { $_.BusType -eq 'USB' } | Sort-Object Number)
if ($usb.Count -eq 0) { Say 'No USB pen drive found. Plug it in and click Make Pen Drive again.' Red; return }
Say 'USB disks on this PC:'
foreach ($d in $usb) { Say ('   ' + $d.Number + '   ' + $d.FriendlyName + '   ' + [math]::Round($d.Size / 1GB) + ' GB') }
$disk = $null
while (-not $disk) {
  $a = ('' + (Read-Host '  Type the number of the pen drive')).Trim()
  $disk = $usb | Where-Object { ('' + $_.Number) -eq $a } | Select-Object -First 1
}
$gb = [math]::Round($disk.Size / 1e9)
if ($gb -lt 15) { Say ('That pen drive is ' + $gb + ' GB - it needs 16 GB or more.') Red; return }
Say ('EVERYTHING ON "' + $disk.FriendlyName + '" WILL BE ERASED.') Red
$a = ('' + (Read-Host ('  To confirm, type its size in GB (' + $gb + ')'))).Trim()
if ($a -ne ('' + $gb)) { Say 'Not confirmed - nothing was changed.' Yellow; return }

Say 'Erasing...'
try { Clear-Disk -Number $disk.Number -RemoveData -RemoveOEM -Confirm:$false -ErrorAction Stop } catch {}
Initialize-Disk -Number $disk.Number -PartitionStyle MBR -ErrorAction SilentlyContinue
$size = [math]::Min($disk.Size - 8MB, 32GB - 8MB)
$part = New-Partition -DiskNumber $disk.Number -Size $size -IsActive -AssignDriveLetter
Format-Volume -Partition $part -FileSystem FAT32 -NewFileSystemLabel 'DBPENDRIVE' -Confirm:$false | Out-Null
$V = '' + (Get-Partition -DiskNumber $disk.Number -PartitionNumber $part.PartitionNumber).DriveLetter + ':'
if (-not (Test-Path ($V + '\'))) { Say 'Could not format the pen drive.' Red; return }

$Base = $PUB
& $curl -fs -m 4 -o NUL ($TS + '/manifest.txt')
if ($LASTEXITCODE -eq 0) { $Base = $TS; Say 'Downloading over Tailscale (fast).' } else { Say 'Downloading over the internet.' }
$man = Join-Path $env:TEMP 'dbpen-manifest.txt'
& $curl -fsSL --retry 5 -o $man ($Base + '/manifest.txt')
if ($LASTEXITCODE -ne 0) { Say 'Could not reach the office server. Check the internet and click Make Pen Drive again.' Red; return }
$files = @(Get-Content $man | Where-Object { $_ -match '^\d+ ' })
$total = 0; foreach ($l in $files) { $total += [double]($l.Split(' ')[0]) }
Say ('Copying ' + $files.Count + ' files, ' + [math]::Round($total / 1e9, 1) + ' GB. This takes a while - leave this window open.')
$bad = 0; $i = 0
foreach ($l in $files) {
  $i++
  $sz = [int64]($l.Split(' ')[0]); $p = $l.Substring($l.IndexOf(' ') + 1)
  $dest = Join-Path $V ($p -replace '/', '\')
  New-Item -ItemType Directory -Force -Path (Split-Path $dest) | Out-Null
  Say ('[' + $i + '/' + $files.Count + '] ' + $p)
  for ($t = 0; $t -lt 5; $t++) {
    & $curl -fL --retry 5 --retry-delay 3 -C - -# -o $dest ($Base + '/' + $p)
    if ($LASTEXITCODE -eq 0) { break }
    Start-Sleep 3
  }
  if (-not (Test-Path $dest) -or (Get-Item $dest).Length -ne $sz) { $bad++ }
}
if ($bad -gt 0) { Say ('' + $bad + ' file(s) did not copy completely. Click Make Pen Drive again.') Red; return }

$D = $V + '\db'
New-Item -ItemType Directory -Force -Path ($D + '\office'), ($D + '\drivers') | Out-Null
foreach ($f in @(__SMALLPS__)) {
  & $curl -fsSL --retry 5 -o (Join-Path $D $f) ($ERP + '/q/usb-files/' + $f)
  if ($LASTEXITCODE -ne 0) { Say ('Could not get ' + $f + ' from the ERP.') Red; return }
}
& $curl -fsSL --retry 5 -o ($D + '\office\office.xml') ($ERP + '/q/usb-files/office.xml?kind=' + $Office)
Set-Content ($D + '\key.txt') $Key -Encoding ASCII
if ($WifiB64) { [IO.File]::WriteAllBytes(($D + '\wifi.xml'), [Convert]::FromBase64String($WifiB64)) }
Set-Content ($D + '\drivers\README.txt') 'Put storage drivers (.inf with their files, e.g. Intel RST / VMD) here if a laptop says "No internal disk found".' -Encoding ASCII
Remove-Item $man -Force -ErrorAction SilentlyContinue
Say ''
Say 'The pen drive is ready - remove it safely from the taskbar, then unplug it.' Green
Say 'On each laptop: plug it in, power on, press the boot-menu key (Lenovo / Dell F12, HP F9),'
Say 'pick the pen drive, press 1 or 2, and pull the pen drive out when it beeps.'
}
`

const fill = (tpl: string, i: WriterInput) => tpl
  .replace('__KEY__', q(i.key))
  .replace('__TS__', q(i.bases.tailscale))
  .replace('__PUB__', q(i.bases.public))
  .replace('__ERP__', q(i.erp))
  .replace('__OFFICE__', i.officeKind)
  .replace('__WIFI__', i.wifiXml ? b64(i.wifiXml) : '')

export function buildMacWriter(i: WriterInput): string {
  return fill(MAC, i).replace('__SMALL__', SMALL_FILES.join(' '))
}

export function buildWinWriter(i: WriterInput): string {
  return fill(WIN, i).replace('__SMALLPS__', SMALL_FILES.map((f) => `'${f}'`).join(', ')).replace(/\r?\n/g, '\r\n')
}

/** What to print when a ticket can't be used (as a script, so the pasted line shows it). */
export function writerError(os: 'mac' | 'win', msg: string): string {
  const m = q(msg)
  return os === 'mac' ? `echo; echo '  ${m}'; echo\n` : `Write-Host ''; Write-Host '  ${m}' -ForegroundColor Red\r\n`
}
