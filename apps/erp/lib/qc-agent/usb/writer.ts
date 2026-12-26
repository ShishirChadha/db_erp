// The scripts behind "New Entry -> Make Pen Drive" (and "Update a pen drive").
// The ERP page shows one line; the person pastes it in Terminal (Mac) or
// PowerShell (Windows):
//   curl -fsSL https://erp.digitalbluez.com/q/pendrive/<ticket>/mac | bash
//   irm https://erp.digitalbluez.com/q/pendrive/<ticket>/win | iex
//
// MAKE (a new pen drive; the ticket works once and carries the drive's new key):
//   1. lists USB disks only, confirms by typed size, erases FAT32;
//   2. gets the big files (boot files, Windows 11/10 Pro, Chrome, Office
//      installer) from the FASTEST source available, in this order:
//        a. this computer's own copy   (~/DBPenDrive/bundle, C:\DBPenDrive\bundle)
//        b. another DB pen drive plugged in at the same time
//        c. Windows only: Windows ISO files on this PC (built with DISM)
//        d. the office server -- over Tailscale (~35 min) or the internet
//           (hours; emergency). Keeps a copy on this computer when there's room.
//   3. reads every big file back from the stick and compares it with the office
//      server's sha256.txt (or the source copy): a fake pen drive (smaller than
//      it says) or a faulty one takes the files without an error and loses them,
//      and a laptop then can't start from it (2026-12-22: a "128 GB" VendorCo
//      stick, F12 on a T460 just returned to the menu). One retry, then refused.
//   4. adds the small files (scripts, key, shop Wi-Fi) and ejects.
// UPDATE (an existing DB pen drive; keeps its key): replaces the small files,
// and only the big files that differ from the newest copy available.
//
// Mac: bash 3.2 + built-in tools. Windows: PowerShell 5.1 + curl.exe + DISM.
// curl always runs with -g: some boot files have {braces} in their names.
// ASCII, no backticks, no dollar-brace.

export interface WriterInput {
  mode: 'make' | 'update'
  erp: string
  key: string
  bases: { public: string; tailscale: string }
  officeKind: 'home' | 'business'
  wifiXml: string | null
}

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64')
const q = (s: string) => s.replace(/'/g, '')

export const SMALL_FILES = ['deploy.cmd', 'firstlogon.ps1', 'unattend.xml', 'chrome-assoc.xml', 'go.ps1', 'fix.cmd']

const MAC = String.raw`#!/bin/bash
# DB pen drive writer (Mac)
MODE='__MODE__'
KEY='__KEY__'
TS='__TS__'
PUB='__PUB__'
ERP='__ERP__'
OFFICE='__OFFICE__'
WIFI_B64='__WIFI__'
CACHE="$HOME/DBPenDrive/bundle"
T="/tmp/dbpen.$$"
mkdir -p "$T"
say() { printf '  %s\n' "$*"; }
die() { printf '\n  \033[31m%s\033[0m\n\n' "$*"; rm -rf "$T"; exit 1; }
ask() { REPLY=''; printf '  %s ' "$1"; read -r REPLY < /dev/tty; }
built() { sed -n 's/^# built //p' "$1" 2>/dev/null | head -1; }
gb() { awk '/^[0-9]/ {s+=$1} END {printf "%.1f", s/1e9}' "$1"; }
# complete DIR MANIFEST -> true if every listed file is there with the right size
complete() {
  [ -f "$2" ] || return 1
  local bad
  bad=$(grep '^[0-9]' "$2" | while read -r SZ P; do H=$(stat -f %z "$1/$P" 2>/dev/null || echo x); [ "$H" = "$SZ" ] || { echo x; break; }; done)
  [ -z "$bad" ]
}
# copy_local SRC MANIFEST DEST -- only files missing or of the wrong size
copy_local() {
  local n=0 tot
  tot=$(grep -c '^[0-9]' "$2")
  grep '^[0-9]' "$2" | while read -r SZ P; do
    n=$((n + 1))
    H=$(stat -f %z "$3/$P" 2>/dev/null || echo x)
    [ "$H" = "$SZ" ] && continue
    mkdir -p "$3/$(dirname "$P")"
    say "[$n/$tot] $P"
    cp "$1/$P" "$3/$P" || echo "$P" >> "$T/bad"
  done
}
# copy_server BASE MANIFEST DEST -- resumes; skips files already complete
copy_server() {
  local n=0 tot
  tot=$(grep -c '^[0-9]' "$2")
  grep '^[0-9]' "$2" | while read -r SZ P; do
    n=$((n + 1))
    H=$(stat -f %z "$3/$P" 2>/dev/null || echo x)
    [ "$H" = "$SZ" ] && continue
    mkdir -p "$3/$(dirname "$P")"
    say "[$n/$tot] $P"
    for TRY in 1 2 3 4 5; do
      curl -fLg --retry 5 --retry-delay 3 -C - -# -o "$3/$P" "$1/$P" < /dev/null && break
      sleep 3
    done
  done
}
# prune DEST MANIFEST -- drop Windows image parts the manifest no longer lists
prune() {
  for f in "$1"/db/images/*.swm; do
    [ -e "$f" ] || continue
    p="db/images/$(basename "$f")"
    grep -q " $p\$" "$2" || rm -f "$f"
  done
}
# remount -- unmount + mount the pen drive, so reading it back comes from the
# stick itself and not from this Mac's memory of what was written
remount() {
  local dev mp
  dev=$(diskutil info "$V" 2>/dev/null | sed -n 's/^ *Device Node: *//p')
  [ -n "$dev" ] || return 0
  sync
  diskutil unmount "$dev" >/dev/null 2>&1 || diskutil unmount force "$dev" >/dev/null 2>&1
  diskutil mount "$dev" >/dev/null 2>&1
  for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
    mp=$(diskutil info "$dev" 2>/dev/null | sed -n 's/^ *Mount Point: *//p')
    [ -n "$mp" ] && [ -d "$mp" ] && break
    sleep 1
  done
  [ -n "$mp" ] && [ -d "$mp" ] || die 'The pen drive did not come back. Unplug it, plug it in and run the same line again.'
  V="$mp"
}
# readback LIST -- prints the "<size> <path>" lines whose file on the pen drive
# differs from the server's checksum (or, without one, from the source copy)
readback() {
  grep '^[0-9]' "$1" | while read -r SZ P; do
    E=''
    [ -n "$SUMS" ] && E=$(awk -v p="$P" 'substr($0, 67) == p { print substr($0, 1, 64); exit }' "$SUMS")
    if [ -n "$E" ]; then
      A=$(shasum -a 256 "$V/$P" 2>/dev/null | awk '{print $1}')
      [ "$A" = "$E" ] || echo "$SZ $P"
    elif [ -n "$SRC" ]; then
      cmp -s "$SRC/$P" "$V/$P" || echo "$SZ $P"
    fi
  done
}
room_for() { # MANIFEST -> true if this Mac has the bundle size + 5 GB free
  local freek needk
  freek=$(df -k "$HOME" | awk 'NR==2 {print $4}')
  needk=$(awk '/^[0-9]/ {s+=$1} END {printf "%d", s/1024 + 5*1024*1024}' "$1")
  [ "$freek" -gt "$needk" ]
}

echo
if [ "$MODE" = update ]; then say 'DB pen drive - update'; else say 'DB pen drive - Windows 11/10 Pro + Chrome + Microsoft 365 + Auto Check'; fi
say '-----------------------------------------------------------------------'
echo

# The server's list of files (tiny): which Windows is newest, and what to copy.
SRV=''
if curl -fsg -m 4 -o "$T/srv.txt" "$TS/manifest.txt"; then SRV="$TS"
elif curl -fsg -m 30 -o "$T/srv.txt" "$PUB/manifest.txt"; then SRV="$PUB"; fi

# ---------------- the pen drive ----------------
if [ "$MODE" = update ]; then
  N=0
  for v in /Volumes/*; do [ -f "$v/db/key.txt" ] && { N=$((N + 1)); eval "DRV$N=\"\$v\""; say "   $N  $v"; }; done
  [ "$N" -gt 0 ] || die 'No DB pen drive found. Plug it in and run the same line again.'
  V="$DRV1"
  if [ "$N" -gt 1 ]; then
    while :; do ask "Which one to update (1-$N)?"; case "$REPLY" in [1-9]) [ "$REPLY" -le "$N" ] && { eval "V=\"\$DRV$REPLY\""; break; } ;; esac; done
  fi
  say "Updating $V"
  NEED=0
  if [ -n "$SRV" ]; then complete "$V" "$T/srv.txt" || NEED=1; fi
else
  say 'USB disks on this Mac:'
  DISKS=$(diskutil list external physical 2>/dev/null | sed -n 's|^/dev/\(disk[0-9]*\) (external, physical):.*|\1|p')
  [ -n "$DISKS" ] || die 'No USB pen drive found. Plug it in, then click Make Pen Drive again for a new line.'
  for d in $DISKS; do
    NAME=$(diskutil info "$d" | sed -n 's/^ *Device \/ Media Name: *//p')
    SIZE=$(diskutil info "$d" | sed -n 's/^ *Disk Size: *\([0-9.]* [A-Z]B\).*/\1/p')
    TAG=''
    for v in $(diskutil list "$d" | awk '/s[0-9]+$/ {print $NF}'); do
      MP=$(diskutil info "$v" 2>/dev/null | sed -n 's/^ *Mount Point: *//p')
      [ -n "$MP" ] && [ -f "$MP/db/key.txt" ] && TAG='   (already a DB pen drive)'
    done
    say "   $d   $NAME   $SIZE$TAG"
  done
  echo
  D=''
  while [ -z "$D" ]; do
    ask "Type the disk to ERASE and make a pen drive (e.g. $(echo $DISKS | awk '{print $1}')):"
    A=$(echo "$REPLY" | sed 's|/dev/||')
    for d in $DISKS; do [ "$d" = "$A" ] && D=$d; done
  done
  BYTES=$(diskutil info "$D" | sed -n 's/^ *Disk Size:.*(\([0-9]*\) Bytes).*/\1/p')
  GB=$(( (BYTES + 500000000) / 1000000000 ))
  [ "$GB" -ge 15 ] || die "That pen drive is $GB GB - it needs 16 GB or more."
  printf '\n  \033[31mEVERYTHING ON %s WILL BE ERASED.\033[0m\n' "$D"
  ask "To confirm, type its size in GB ($GB):"
  [ "$REPLY" = "$GB" ] || die 'Not confirmed - nothing was changed.'
  say 'Erasing...'
  diskutil eraseDisk FAT32 DBPENDRIVE MBRFormat "/dev/$D" >/dev/null || die 'Could not erase the pen drive.'
  V=''
  for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
    V=$(diskutil info "/dev/$D"s1 2>/dev/null | sed -n 's/^ *Mount Point: *//p')
    [ -n "$V" ] && [ -d "$V" ] && break
    sleep 1
  done
  [ -n "$V" ] || die 'The pen drive did not come back after erasing. Unplug it, plug it in and try again.'
  mdutil -i off "$V" >/dev/null 2>&1; touch "$V/.metadata_never_index"
  NEED=1
fi

# ---------------- the big files: fastest source first ----------------
SRC=''; SRCMAN=''
if [ "$NEED" = 1 ]; then
  if complete "$CACHE" "$CACHE/manifest.txt"; then
    SRC="$CACHE"; SRCMAN="$CACHE/manifest.txt"
    say "Using this Mac's copy of the Windows files (from $(built "$SRCMAN"))."
    if [ -n "$SRV" ] && [ "$(built "$T/srv.txt")" != "$(built "$SRCMAN")" ]; then
      ask 'The office server has newer Windows files. Enter = use this Mac'"'"'s copy (fast), U = refresh this Mac'"'"'s copy from the server first:'
      case "$REPLY" in u|U) SRC='' ;; esac
    fi
  fi
  if [ -z "$SRC" ]; then
    for v in /Volumes/*; do
      [ "$v" = "$V" ] && continue
      [ -f "$v/db/deploy.cmd" ] || continue
      m="$v/db/manifest.txt"; [ -f "$m" ] || m="$T/srv.txt"
      if complete "$v" "$m"; then SRC="$v"; SRCMAN="$m"; say "Copying from the DB pen drive in $v (fast)."; break; fi
    done
  fi
  if [ -z "$SRC" ]; then
    [ -n "$SRV" ] || die 'No copy of the Windows files on this Mac, no other DB pen drive plugged in, and the office server cannot be reached.'
    if [ "$SRV" = "$TS" ]; then
      say "Downloading $(gb "$T/srv.txt") GB from the office server over the private route (about 35 minutes)."
    else
      say 'No copy on this Mac and no other DB pen drive plugged in.'
      say "Downloading $(gb "$T/srv.txt") GB from the office server over the internet can take SEVERAL HOURS."
      say 'Faster: plug a DB pen drive in next to this one, or use the computer that has a copy.'
      ask 'Type Y to download from the server anyway (emergency):'
      case "$REPLY" in y|Y) ;; *) die 'Stopped. Plug in a DB pen drive next to this one and run the same line again.' ;; esac
    fi
    if room_for "$T/srv.txt"; then
      ask "Keep a copy on this Mac too, so the next pen drive takes minutes ($(gb "$T/srv.txt") GB)? Enter = yes, N = no:"
      case "$REPLY" in n|N) ;; *)
        mkdir -p "$CACHE"
        copy_server "$SRV" "$T/srv.txt" "$CACHE"
        prune "$CACHE" "$T/srv.txt"
        if complete "$CACHE" "$T/srv.txt"; then cp "$T/srv.txt" "$CACHE/manifest.txt"; SRC="$CACHE"; SRCMAN="$CACHE/manifest.txt"; fi
      ;; esac
    fi
    if [ -z "$SRC" ]; then
      copy_server "$SRV" "$T/srv.txt" "$V"
      SRCMAN="$T/srv.txt"
    fi
  elif [ "$SRC" != "$CACHE" ] && [ ! -f "$CACHE/manifest.txt" ] && room_for "$SRCMAN"; then
    ask "Also keep a copy on this Mac, so the next pen drive needs no other drive ($(gb "$SRCMAN") GB)? Enter = no, Y = yes:"
    case "$REPLY" in y|Y) mkdir -p "$CACHE"; copy_local "$SRC" "$SRCMAN" "$CACHE"; complete "$CACHE" "$SRCMAN" && cp "$SRCMAN" "$CACHE/manifest.txt" ;; esac
  fi
  [ -n "$SRC" ] && copy_local "$SRC" "$SRCMAN" "$V"
  prune "$V" "$SRCMAN"
  complete "$V" "$SRCMAN" || die 'Some files did not copy completely. Run the same line again (or click again for a new one) - it carries on where it stopped.'
  mkdir -p "$V/db"
  cp "$SRCMAN" "$V/db/manifest.txt"
else
  say 'The Windows files on this pen drive are already the newest - only the small files are updated.'
fi

# ---------------- read the pen drive back (fake / faulty sticks) ----------------
[ -n "$SRCMAN" ] || { [ -n "$SRV" ] && SRCMAN="$T/srv.txt"; }
SUMS=''
if [ -n "$SRCMAN" ] && [ -n "$SRV" ] && [ "$(built "$T/srv.txt")" = "$(built "$SRCMAN")" ] && curl -fsg -m 30 -o "$T/sums" "$SRV/sha256.txt"; then SUMS="$T/sums"; fi
if [ -n "$SRCMAN" ] && { [ -n "$SUMS" ] || [ -n "$SRC" ]; }; then
  say 'Checking the pen drive - reading every file back (a few minutes)...'
  remount
  readback "$SRCMAN" > "$T/badv"
  if [ -s "$T/badv" ]; then
    say "$(grep -c . "$T/badv") file(s) read back wrong - copying them once more..."
    while read -r SZ P; do rm -f "$V/$P"; done < "$T/badv"
    if [ -n "$SRC" ]; then copy_local "$SRC" "$T/badv" "$V"; else copy_server "$SRV" "$T/badv" "$V"; fi
    remount
    readback "$T/badv" > "$T/badv2"
    if [ -s "$T/badv2" ]; then
      say "Still wrong: $(head -1 "$T/badv2" | cut -d' ' -f2-)"
      die 'This pen drive does not keep what is written to it: it is fake (smaller than it says) or faulty, and a laptop cannot start from it. Use another pen drive (a known brand: SanDisk, HP, Kingston, Samsung) and click Make Pen Drive again.'
    fi
  fi
  mkdir -p "$V/db"
  [ -n "$SUMS" ] && cp "$SUMS" "$V/db/sha256.txt"
  say 'Checked: every file on the pen drive reads back correctly.'
else
  say 'Could not check the pen drive (no checksums from the office server).'
fi

# ---------------- the driver library (drivers this shop's models needed before) ----------------
LIBN=0
if [ -n "$SRV" ] && curl -fsg -m 30 -o "$T/lib.txt" "$SRV/db/driverlib/manifest.txt"; then LIBN=$(grep -c '^[0-9]' "$T/lib.txt"); fi
if [ "$LIBN" -gt 0 ]; then
  say "Driver library: $LIBN file(s)."
  grep '^[0-9]' "$T/lib.txt" | while read -r SZ P; do
    H=$(stat -f %z "$V/$P" 2>/dev/null || echo x)
    [ "$H" = "$SZ" ] && continue
    mkdir -p "$V/$(dirname "$P")"
    GOT=''
    for SD in "$CACHE" "$SRC"; do
      [ -n "$SD" ] && [ "$SD" != "$V" ] || continue
      H2=$(stat -f %z "$SD/$P" 2>/dev/null || echo x)
      if [ "$H2" = "$SZ" ]; then cp "$SD/$P" "$V/$P" && GOT=1 && break; fi
    done
    [ -n "$GOT" ] || { say "   $P"; curl -fLg --retry 5 --retry-delay 3 -C - -s -o "$V/$P" "$SRV/$P" < /dev/null; }
  done
  if [ -d "$V/db/driverlib" ]; then
    (cd "$V" && find db/driverlib -type f ! -name manifest.txt) | while read -r p; do grep -q " $p\$" "$T/lib.txt" || rm -f "$V/$p"; done
  fi
  mkdir -p "$V/db/driverlib"
  cp "$T/lib.txt" "$V/db/driverlib/manifest.txt"
  if [ -f "$CACHE/manifest.txt" ]; then copy_local "$V" "$T/lib.txt" "$CACHE" >/dev/null; mkdir -p "$CACHE/db/driverlib"; cp "$T/lib.txt" "$CACHE/db/driverlib/manifest.txt"; fi
elif [ -z "$SRV" ] && [ -n "$SRC" ] && [ -f "$SRC/db/driverlib/manifest.txt" ]; then
  copy_local "$SRC" "$SRC/db/driverlib/manifest.txt" "$V" >/dev/null
  mkdir -p "$V/db/driverlib"; cp "$SRC/db/driverlib/manifest.txt" "$V/db/driverlib/manifest.txt"
fi

# ---------------- the small files ----------------
mkdir -p "$V/db/office" "$V/db/drivers"
for f in __SMALL__; do curl -fsSLg --retry 5 -o "$V/db/$f" "$ERP/q/usb-files/$f" || die "Could not get $f from the ERP."; done
curl -fsSLg --retry 5 -o "$V/db/office/office.xml" "$ERP/q/usb-files/office.xml?kind=$OFFICE" || die 'Could not get office.xml.'
curl -fsSLg --retry 5 -o "$V/DB Auto Check.cmd" "$ERP/q/usb-files/start.cmd" || die 'Could not get the DB Auto Check starter.'
curl -fsSLg --retry 5 -o "$V/DB Auto Check - copy this line.txt" "$ERP/q/usb-files/line.txt" || die 'Could not get the instructions file.'
[ -n "$KEY" ] && printf '%s\r\n' "$KEY" > "$V/db/key.txt"
if [ -n "$WIFI_B64" ]; then echo "$WIFI_B64" | base64 -D > "$V/db/wifi.xml"; else rm -f "$V/db/wifi.xml"; fi
printf 'Put storage drivers (.inf with their files, e.g. Intel RST / VMD) here if a laptop says "No internal disk found".\r\n' > "$V/db/drivers/README.txt"
dot_clean -m "$V" >/dev/null 2>&1
sync
rm -rf "$T"
diskutil eject "$V" >/dev/null 2>&1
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
$Mode = '__MODE__'
$Key = '__KEY__'
$TS = '__TS__'
$PUB = '__PUB__'
$ERP = '__ERP__'
$Office = '__OFFICE__'
$WifiB64 = '__WIFI__'
$Cache = 'C:\DBPenDrive\bundle'
$T = Join-Path $env:TEMP ('dbpen-' + $PID)
New-Item -ItemType Directory -Force -Path $T | Out-Null
function Say($t, $c) { if (-not $c) { $c = 'White' }; Write-Host ('  ' + $t) -ForegroundColor $c }
function Ask($t) { return ('' + (Read-Host ('  ' + $t))).Trim() }
function Built($m) { if (Test-Path $m) { $l = Get-Content $m | Where-Object { $_ -like '# built *' } | Select-Object -First 1; if ($l) { return $l.Substring(8) } }; return '' }
function Lines($m) { return @(Get-Content $m | Where-Object { $_ -match '^\d+ ' }) }
function GB($m) { $s = 0; foreach ($l in (Lines $m)) { $s += [double]($l.Split(' ')[0]) }; return [math]::Round($s / 1e9, 1) }
function Complete($dir, $m) {
  if (-not (Test-Path $m)) { return $false }
  foreach ($l in (Lines $m)) {
    $sz = [int64]($l.Split(' ')[0]); $p = $l.Substring($l.IndexOf(' ') + 1)
    $f = Join-Path $dir ($p -replace '/', '\')
    if (-not (Test-Path -LiteralPath $f) -or (Get-Item -LiteralPath $f).Length -ne $sz) { return $false }
  }
  return $true
}
function Copy-Local($src, $m, $dest) {
  $all = Lines $m; $i = 0
  foreach ($l in $all) {
    $i++
    $sz = [int64]($l.Split(' ')[0]); $p = $l.Substring($l.IndexOf(' ') + 1) -replace '/', '\'
    $to = Join-Path $dest $p
    if ((Test-Path -LiteralPath $to) -and (Get-Item -LiteralPath $to).Length -eq $sz) { continue }
    New-Item -ItemType Directory -Force -Path (Split-Path $to) | Out-Null
    Say ('[' + $i + '/' + $all.Count + '] ' + $p)
    Copy-Item -LiteralPath (Join-Path $src $p) -Destination $to -Force
  }
}
$curl = Join-Path $env:SystemRoot 'System32\curl.exe'
function Copy-Server($base, $m, $dest) {
  $all = Lines $m; $i = 0
  foreach ($l in $all) {
    $i++
    $sz = [int64]($l.Split(' ')[0]); $p = $l.Substring($l.IndexOf(' ') + 1)
    $to = Join-Path $dest ($p -replace '/', '\')
    if ((Test-Path -LiteralPath $to) -and (Get-Item -LiteralPath $to).Length -eq $sz) { continue }
    New-Item -ItemType Directory -Force -Path (Split-Path $to) | Out-Null
    Say ('[' + $i + '/' + $all.Count + '] ' + $p)
    for ($t = 0; $t -lt 5; $t++) { & $curl -fLg --retry 5 --retry-delay 3 -C - -# -o $to ($base + '/' + $p); if ($LASTEXITCODE -eq 0) { break }; Start-Sleep 3 }
  }
}
function Prune($dest, $m) {
  $listed = Lines $m | ForEach-Object { $_.Substring($_.IndexOf(' ') + 1) }
  Get-ChildItem (Join-Path $dest 'db\images') -Filter *.swm -ErrorAction SilentlyContinue | ForEach-Object {
    if ($listed -notcontains ('db/images/' + $_.Name)) { Remove-Item -LiteralPath $_.FullName -Force }
  }
}
function RoomFor($m) {
  $free = (Get-PSDrive C).Free
  $s = 0; foreach ($l in (Lines $m)) { $s += [double]($l.Split(' ')[0]) }
  return ($free -gt ($s + 5GB))
}
function Flush-Stick {
  # Reading back must come from the stick, not this PC's memory of what was
  # written: flush, then dismount (Windows mounts it again on the next read).
  try { Write-VolumeCache -DriveLetter $V.Substring(0, 1) -ErrorAction Stop } catch {}
  fsutil volume dismount $V | Out-Null
  Start-Sleep 2
  for ($i = 0; $i -lt 15 -and -not (Test-Path ($V + '\')); $i++) { Start-Sleep 1 }
}
function ReadBack($list) {
  # "<size> <path>" lines whose file on the pen drive differs from the server's
  # checksum (or, without one, from the source copy)
  $bad = @()
  foreach ($l in $list) {
    $p = $l.Substring($l.IndexOf(' ') + 1); $rel = $p -replace '/', '\'
    $e = ''
    if ($Sums.ContainsKey($p)) { $e = $Sums[$p] }
    elseif ($Src) { $s = Join-Path $Src $rel; if (Test-Path -LiteralPath $s) { $e = (Get-FileHash -LiteralPath $s -Algorithm SHA256).Hash.ToLower() } }
    if (-not $e) { continue }
    $a = ''
    try { $a = (Get-FileHash -LiteralPath (Join-Path $V $rel) -Algorithm SHA256 -ErrorAction Stop).Hash.ToLower() } catch {}
    if ($a -ne $e) { $bad += $l }
  }
  return $bad
}
function Write-Manifest($dir, $head) {
  $out = @('# built ' + (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')) + $head
  $root = (Resolve-Path $dir).Path.TrimEnd('\') + '\'
  Get-ChildItem $dir -Recurse -File | Where-Object { $_.Name -ne 'manifest.txt' } | Sort-Object FullName | ForEach-Object {
    $out += ('' + $_.Length + ' ' + ($_.FullName.Substring($root.Length) -replace '\\', '/'))
  }
  Set-Content (Join-Path $dir 'manifest.txt') $out -Encoding ASCII
}
function Pro-Image($iso, $tag) {
  $img = Mount-DiskImage -ImagePath $iso -PassThru
  $dl = ($img | Get-Volume).DriveLetter + ':'
  $src = $dl + '\sources\install.wim'; if (-not (Test-Path $src)) { $src = $dl + '\sources\install.esd' }
  $pro = Get-WindowsImage -ImagePath $src | Where-Object { $_.ImageName -match '^Windows 1[01] Pro$' } | Select-Object -First 1
  if (-not $pro) { Dismount-DiskImage -ImagePath $iso | Out-Null; return $null }
  $info = Get-WindowsImage -ImagePath $src -Index $pro.ImageIndex
  Say ('Taking ' + $pro.ImageName + ' from the ISO (10-20 minutes)...')
  $tmp = Join-Path $T ($tag + '.wim')
  dism /Export-Image ('/SourceImageFile:' + $src) ('/SourceIndex:' + $pro.ImageIndex) ('/DestinationImageFile:' + $tmp) /Compress:max | Out-Null
  New-Item -ItemType Directory -Force -Path (Join-Path $Cache 'db\images') | Out-Null
  dism /Split-Image ('/ImageFile:' + $tmp) ('/SWMFile:' + (Join-Path $Cache ('db\images\' + $tag + '.swm'))) /FileSize:3800 | Out-Null
  Remove-Item $tmp -Force -ErrorAction SilentlyContinue
  return @{ letter = $dl; head = ('# image ' + $tag + ' ' + $pro.ImageName + ' ' + $info.Version) }
}
function Build-FromIso {
  $iso11 = (Ask 'Full path of the Windows 11 ISO on this PC (e.g. C:\Users\you\Downloads\Win11.iso)').Trim('"')
  if (-not (Test-Path $iso11)) { Say 'File not found.' Red; return $false }
  $iso10 = (Ask 'Full path of the Windows 10 ISO (Enter to skip)').Trim('"')
  if (Test-Path $Cache) { Remove-Item $Cache -Recurse -Force }
  New-Item -ItemType Directory -Force -Path (Join-Path $Cache 'sources'), (Join-Path $Cache 'db\office') | Out-Null
  $r = Pro-Image $iso11 'win11pro'
  if (-not $r) { Say 'That ISO has no Windows 11 Pro edition.' Red; return $false }
  $head = @($r.head)
  foreach ($x in @('bootmgr', 'bootmgr.efi')) { Copy-Item ($r.letter + '\' + $x) $Cache -Force }
  foreach ($x in @('boot', 'efi')) { Copy-Item ($r.letter + '\' + $x) $Cache -Recurse -Force }
  Say 'Preparing the boot system...'
  $bw = Join-Path $Cache 'sources\boot.wim'
  dism /Export-Image ('/SourceImageFile:' + $r.letter + '\sources\boot.wim') /SourceIndex:2 ('/DestinationImageFile:' + $bw) /Bootable | Out-Null
  Dismount-DiskImage -ImagePath $iso11 | Out-Null
  $mnt = Join-Path $T 'mount'
  New-Item -ItemType Directory -Force -Path $mnt | Out-Null
  dism /Mount-Image ('/ImageFile:' + $bw) /Index:1 ('/MountDir:' + $mnt) | Out-Null
  foreach ($x in @('dbstart.cmd', 'winpeshl.ini')) { & $curl -fsSLg -o (Join-Path $mnt ('Windows\System32\' + $x)) ($ERP + '/q/usb-files/' + $x) }
  dism /Unmount-Image ('/MountDir:' + $mnt) /Commit | Out-Null
  if ($iso10 -and (Test-Path $iso10)) { $r10 = Pro-Image $iso10 'win10pro'; if ($r10) { Dismount-DiskImage -ImagePath $iso10 | Out-Null; $head += $r10.head } }
  Say 'Downloading Chrome and the Office installer...'
  & $curl -fsSLg -o (Join-Path $Cache 'db\chrome.msi') 'https://dl.google.com/dl/chrome/install/googlechromestandaloneenterprise64.msi'
  & $curl -fsSLg -o (Join-Path $Cache 'db\office\setup.exe') 'https://officecdn.microsoft.com/pr/wsus/setup.exe'
  Write-Manifest $Cache $head
  return (Complete $Cache (Join-Path $Cache 'manifest.txt'))
}

try { $host.UI.RawUI.WindowTitle = 'DB pen drive' } catch {}
Say ''
if ($Mode -eq 'update') { Say 'DB pen drive - update' Cyan } else { Say 'DB pen drive - Windows 11/10 Pro + Chrome + Microsoft 365 + Auto Check' Cyan }
Say '-----------------------------------------------------------------------' Cyan
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) { Say 'Run this in Terminal (Admin) / PowerShell (Admin). Click again on the ERP for a new line.' Red; return }
if (-not (Test-Path $curl)) { Say 'This Windows is too old (no curl.exe). Use Windows 10 1803 or newer, or a Mac.' Red; return }

$srvMan = Join-Path $T 'srv.txt'
$Srv = ''
& $curl -fsg -m 4 -o $srvMan ($TS + '/manifest.txt')
if ($LASTEXITCODE -eq 0) { $Srv = $TS } else { & $curl -fsg -m 30 -o $srvMan ($PUB + '/manifest.txt'); if ($LASTEXITCODE -eq 0) { $Srv = $PUB } }

# ---------------- the pen drive ----------------
$V = ''
if ($Mode -eq 'update') {
  $drives = @([IO.DriveInfo]::GetDrives() | Where-Object { $_.IsReady -and (Test-Path (Join-Path $_.RootDirectory.FullName 'db\key.txt')) })
  if ($drives.Count -eq 0) { Say 'No DB pen drive found. Plug it in and run the same line again.' Red; return }
  for ($i = 0; $i -lt $drives.Count; $i++) { Say ('   ' + ($i + 1) + '  ' + $drives[$i].Name + '  ' + $drives[$i].VolumeLabel) }
  $pick = 0
  if ($drives.Count -gt 1) { while ($pick -lt 1 -or $pick -gt $drives.Count) { $a = Ask ('Which one to update (1-' + $drives.Count + ')'); [int]::TryParse($a, [ref]$pick) | Out-Null } } else { $pick = 1 }
  $V = $drives[$pick - 1].Name.TrimEnd('\')
  Say ('Updating ' + $V)
  $need = $false
  if ($Srv) { $need = -not (Complete $V $srvMan) }
} else {
  $usb = @(Get-Disk | Where-Object { $_.BusType -eq 'USB' } | Sort-Object Number)
  if ($usb.Count -eq 0) { Say 'No USB pen drive found. Plug it in and click Make Pen Drive again.' Red; return }
  Say 'USB disks on this PC:'
  foreach ($d in $usb) {
    $tag = ''
    foreach ($pp in @(Get-Partition -DiskNumber $d.Number -ErrorAction SilentlyContinue | Where-Object { $_.DriveLetter })) { if (Test-Path ('' + $pp.DriveLetter + ':\db\key.txt')) { $tag = '   (already a DB pen drive)' } }
    Say ('   ' + $d.Number + '   ' + $d.FriendlyName + '   ' + [math]::Round($d.Size / 1GB) + ' GB' + $tag)
  }
  $disk = $null
  while (-not $disk) { $a = Ask 'Type the number of the disk to ERASE and make a pen drive'; $disk = $usb | Where-Object { ('' + $_.Number) -eq $a } | Select-Object -First 1 }
  $gb = [math]::Round($disk.Size / 1e9)
  if ($gb -lt 15) { Say ('That pen drive is ' + $gb + ' GB - it needs 16 GB or more.') Red; return }
  Say ('EVERYTHING ON "' + $disk.FriendlyName + '" WILL BE ERASED.') Red
  $a = Ask ('To confirm, type its size in GB (' + $gb + ')')
  if ($a -ne ('' + $gb)) { Say 'Not confirmed - nothing was changed.' Yellow; return }
  Say 'Erasing...'
  try { Clear-Disk -Number $disk.Number -RemoveData -RemoveOEM -Confirm:$false -ErrorAction Stop } catch {}
  Initialize-Disk -Number $disk.Number -PartitionStyle MBR -ErrorAction SilentlyContinue
  $size = [math]::Min($disk.Size - 8MB, 32GB - 8MB)
  $part = New-Partition -DiskNumber $disk.Number -Size $size -IsActive -AssignDriveLetter
  Format-Volume -Partition $part -FileSystem FAT32 -NewFileSystemLabel 'DBPENDRIVE' -Confirm:$false | Out-Null
  $V = '' + (Get-Partition -DiskNumber $disk.Number -PartitionNumber $part.PartitionNumber).DriveLetter + ':'
  if (-not (Test-Path ($V + '\'))) { Say 'Could not format the pen drive.' Red; return }
  $need = $true
}

# ---------------- the big files: fastest source first ----------------
$Src = ''; $SrcMan = ''
if ($need) {
  $cMan = Join-Path $Cache 'manifest.txt'
  if (Complete $Cache $cMan) {
    $Src = $Cache; $SrcMan = $cMan
    Say ('Using this PC' + "'" + 's copy of the Windows files (from ' + (Built $cMan) + ').')
    if ($Srv -and ((Built $srvMan) -ne (Built $cMan))) {
      $a = Ask ('The office server has newer Windows files. Enter = use this PC' + "'" + 's copy (fast), U = refresh it from the server first')
      if ($a.ToUpper() -eq 'U') { $Src = '' }
    }
  }
  if (-not $Src) {
    foreach ($dr in [IO.DriveInfo]::GetDrives()) {
      if (-not $dr.IsReady) { continue }
      $root = $dr.Name.TrimEnd('\')
      if ($root -eq $V) { continue }
      if (-not (Test-Path ($root + '\db\deploy.cmd'))) { continue }
      $m = $root + '\db\manifest.txt'; if (-not (Test-Path $m)) { $m = $srvMan }
      if (Complete $root $m) { $Src = $root; $SrcMan = $m; Say ('Copying from the DB pen drive in ' + $root + ' (fast).'); break }
    }
  }
  if (-not $Src) {
    Say 'No copy of the Windows files on this PC and no other DB pen drive plugged in.' Yellow
    Say '   1  Use Windows ISO files on this PC (about 20-30 minutes, keeps a copy for next time)'
    if ($Srv -eq $TS) { Say ('   2  Download ' + (GB $srvMan) + ' GB from the office server (private route, about 35 minutes)') }
    elseif ($Srv) { Say ('   2  Download ' + (GB $srvMan) + ' GB from the office server over the internet (can take SEVERAL HOURS - emergency)') }
    $a = Ask 'Choose 1 or 2 (or plug in a DB pen drive next to this one and run the line again)'
    if ($a -eq '1') {
      if (-not (Build-FromIso)) { Say 'Could not prepare the Windows files from the ISO.' Red; return }
      $Src = $Cache; $SrcMan = Join-Path $Cache 'manifest.txt'
    } elseif ($a -eq '2' -and $Srv) {
      if (RoomFor $srvMan) {
        $k = Ask ('Keep a copy on this PC too, so the next pen drive takes minutes (' + (GB $srvMan) + ' GB)? Enter = yes, N = no')
        if ($k.ToUpper() -ne 'N') {
          Copy-Server $Srv $srvMan $Cache; Prune $Cache $srvMan
          if (Complete $Cache $srvMan) { Copy-Item $srvMan (Join-Path $Cache 'manifest.txt') -Force; $Src = $Cache; $SrcMan = Join-Path $Cache 'manifest.txt' }
        }
      }
      if (-not $Src) { Copy-Server $Srv $srvMan $V; $SrcMan = $srvMan }
    } else { Say 'Stopped.' Yellow; return }
  }
  if ($Src) { Copy-Local $Src $SrcMan $V }
  Prune $V $SrcMan
  if (-not (Complete $V $SrcMan)) { Say 'Some files did not copy completely. Run the line again - it carries on where it stopped.' Red; return }
  New-Item -ItemType Directory -Force -Path ($V + '\db') | Out-Null
  Copy-Item $SrcMan ($V + '\db\manifest.txt') -Force
} else { Say 'The Windows files on this pen drive are already the newest - only the small files are updated.' }

# ---------------- read the pen drive back (fake / faulty sticks) ----------------
if (-not $SrcMan -and $Srv) { $SrcMan = $srvMan }
$Sums = @{}
$sf = Join-Path $T 'sums.txt'
if ($SrcMan -and $Srv -and ((Built $srvMan) -eq (Built $SrcMan))) {
  & $curl -fsg -m 30 -o $sf ($Srv + '/sha256.txt')
  if ($LASTEXITCODE -eq 0) { foreach ($l in (Get-Content $sf)) { if ($l.Length -gt 66) { $Sums[$l.Substring(66)] = $l.Substring(0, 64).ToLower() } } }
}
if ($SrcMan -and ($Sums.Count -or $Src)) {
  Say 'Checking the pen drive - reading every file back (a few minutes)...'
  Flush-Stick
  $bad = @(ReadBack (Lines $SrcMan))
  if ($bad.Count) {
    Say ('' + $bad.Count + ' file(s) read back wrong - copying them once more...') Yellow
    $bf = Join-Path $T 'bad.txt'
    Set-Content $bf $bad -Encoding ASCII
    foreach ($l in $bad) { Remove-Item -LiteralPath (Join-Path $V ($l.Substring($l.IndexOf(' ') + 1) -replace '/', '\')) -Force -ErrorAction SilentlyContinue }
    if ($Src) { Copy-Local $Src $bf $V } else { Copy-Server $Srv $bf $V }
    Flush-Stick
    $bad = @(ReadBack $bad)
    if ($bad.Count) {
      Say ('Still wrong: ' + $bad[0].Substring($bad[0].IndexOf(' ') + 1)) Red
      Say 'This pen drive does not keep what is written to it: it is fake (smaller than it says) or faulty,' Red
      Say 'and a laptop cannot start from it. Use another pen drive (a known brand: SanDisk, HP, Kingston, Samsung)' Red
      Say 'and click Make Pen Drive again.' Red
      return
    }
  }
  New-Item -ItemType Directory -Force -Path ($V + '\db') | Out-Null
  if ($Sums.Count) { Copy-Item $sf ($V + '\db\sha256.txt') -Force }
  Say 'Checked: every file on the pen drive reads back correctly.' Green
} else { Say 'Could not check the pen drive (no checksums from the office server).' Yellow }

# ---------------- the driver library (drivers this shop's models needed before) ----------------
$libMan = Join-Path $T 'lib.txt'
$libN = 0
if ($Srv) { & $curl -fsg -m 30 -o $libMan ($Srv + '/db/driverlib/manifest.txt'); if ($LASTEXITCODE -eq 0) { $libN = (Lines $libMan).Count } }
$libDir = $V + '\db\driverlib'
if ($libN -gt 0) {
  Say ('Driver library: ' + $libN + ' file(s).')
  foreach ($l in (Lines $libMan)) {
    $sz = [int64]($l.Split(' ')[0]); $p = $l.Substring($l.IndexOf(' ') + 1); $rel = $p -replace '/', '\'
    $to = Join-Path $V $rel
    if ((Test-Path -LiteralPath $to) -and (Get-Item -LiteralPath $to).Length -eq $sz) { continue }
    New-Item -ItemType Directory -Force -Path (Split-Path $to) | Out-Null
    $got = $false
    foreach ($sd in @($Cache, $Src)) {
      if ($sd -and $sd -ne $V) { $f = Join-Path $sd $rel; if ((Test-Path -LiteralPath $f) -and (Get-Item -LiteralPath $f).Length -eq $sz) { Copy-Item -LiteralPath $f $to -Force; $got = $true; break } }
    }
    if (-not $got) { Say ('   ' + $p); & $curl -fLg --retry 5 --retry-delay 3 -C - -s -o $to ($Srv + '/' + $p) }
  }
  $listed = Lines $libMan | ForEach-Object { $_.Substring($_.IndexOf(' ') + 1) }
  if (Test-Path $libDir) {
    Get-ChildItem $libDir -Recurse -File | Where-Object { $_.Name -ne 'manifest.txt' } | ForEach-Object {
      $rp = $_.FullName.Substring($V.Length + 1) -replace '\\', '/'
      if ($listed -notcontains $rp) { Remove-Item -LiteralPath $_.FullName -Force }
    }
  }
  New-Item -ItemType Directory -Force -Path $libDir | Out-Null
  Copy-Item $libMan (Join-Path $libDir 'manifest.txt') -Force
  if (Test-Path (Join-Path $Cache 'manifest.txt')) {
    Copy-Local $V $libMan $Cache | Out-Null
    New-Item -ItemType Directory -Force -Path (Join-Path $Cache 'db\driverlib') | Out-Null
    Copy-Item $libMan (Join-Path $Cache 'db\driverlib\manifest.txt') -Force
  }
} elseif ((-not $Srv) -and $Src -and (Test-Path (Join-Path $Src 'db\driverlib\manifest.txt'))) {
  Copy-Local $Src (Join-Path $Src 'db\driverlib\manifest.txt') $V | Out-Null
  New-Item -ItemType Directory -Force -Path $libDir | Out-Null
  Copy-Item (Join-Path $Src 'db\driverlib\manifest.txt') (Join-Path $libDir 'manifest.txt') -Force
}

# ---------------- the small files ----------------
$D = $V + '\db'
New-Item -ItemType Directory -Force -Path ($D + '\office'), ($D + '\drivers') | Out-Null
foreach ($f in @(__SMALLPS__)) {
  & $curl -fsSLg --retry 5 -o (Join-Path $D $f) ($ERP + '/q/usb-files/' + $f)
  if ($LASTEXITCODE -ne 0) { Say ('Could not get ' + $f + ' from the ERP.') Red; return }
}
& $curl -fsSLg --retry 5 -o ($D + '\office\office.xml') ($ERP + '/q/usb-files/office.xml?kind=' + $Office)
& $curl -fsSLg --retry 5 -o ($V + '\DB Auto Check.cmd') ($ERP + '/q/usb-files/start.cmd')
& $curl -fsSLg --retry 5 -o ($V + '\DB Auto Check - copy this line.txt') ($ERP + '/q/usb-files/line.txt')
if ($Key) { Set-Content ($D + '\key.txt') $Key -Encoding ASCII }
if ($WifiB64) { [IO.File]::WriteAllBytes(($D + '\wifi.xml'), [Convert]::FromBase64String($WifiB64)) } else { Remove-Item ($D + '\wifi.xml') -Force -ErrorAction SilentlyContinue }
Set-Content ($D + '\drivers\README.txt') 'Put storage drivers (.inf with their files, e.g. Intel RST / VMD) here if a laptop says "No internal disk found".' -Encoding ASCII
Remove-Item $T -Recurse -Force -ErrorAction SilentlyContinue
Say ''
Say 'The pen drive is ready - remove it safely from the taskbar, then unplug it.' Green
Say 'On each laptop: plug it in, power on, press the boot-menu key (Lenovo / Dell F12, HP F9),'
Say 'pick the pen drive, press 1 or 2, and pull the pen drive out when it beeps.'
}
`

const fill = (tpl: string, i: WriterInput) => tpl
  .replace('__MODE__', i.mode)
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

/** What to print when a line can't be used (as a script, so the pasted line shows it). */
export function writerError(os: 'mac' | 'win', msg: string): string {
  const m = q(msg)
  return os === 'mac' ? `echo; echo '  ${m}'; echo\n` : `Write-Host ''; Write-Host '  ${m}' -ForegroundColor Red\r\n`
}
