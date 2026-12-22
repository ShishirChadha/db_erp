#!/bin/bash
# Builds the Auto Check install pen-drive bundle on the office server from
# Microsoft's own Windows ISOs (put them in /srv/pendrive/iso: one with "11"
# in its name, optionally one with "10"). Output: /srv/pendrive/www/bundle,
# served by the pendrive-files nginx (signed links only), swapped in atomically.
#
#   bundle/bootmgr, bootmgr.efi, boot/, efi/      from the Windows 11 ISO
#   bundle/sources/boot.wim                       Windows Setup's boot system, with
#                                                 winpeshl.ini + dbstart.cmd so it runs
#                                                 the pen drive's db\deploy.cmd instead
#   bundle/db/images/win11pro*.swm, win10pro*.swm ONLY the Pro edition, split to 3.8 GB (FAT32)
#   bundle/db/chrome.msi                          Google's offline enterprise installer
#   bundle/db/office/setup.exe                    Microsoft's Office Deployment Tool
#   bundle/manifest.txt                           "<bytes> <path>" lines + "# built/# image" headers
#   bundle/sha256.txt                             "<sha256>  <path>" per file: the writers read the
#                                                 pen drive back and compare (catches fake/faulty sticks)
#
# The small per-pen-drive files (deploy.cmd, firstlogon.ps1, unattend.xml, key,
# Wi-Fi) are NOT here: the writer script fetches them from the ERP for each pen drive.
# Usage: build-bundle.sh   (about 30-60 minutes; needs wimtools + 7zip)
set -euo pipefail
ROOT=/srv/pendrive
ISO=$ROOT/iso
W=$ROOT/work
OUT=$ROOT/www/bundle.new
LIVE=$ROOT/www/bundle
ERP=${ERP:-https://erp.digitalbluez.com}
log() { echo "[$(date +%H:%M:%S)] $*"; }
trap 'echo "[$(date +%H:%M:%S)] FAILED at line $LINENO: $BASH_COMMAND"' ERR

W11=$(ls "$ISO"/*11*.iso 2>/dev/null | head -1 || true)
W10=$(ls "$ISO"/*10*.iso 2>/dev/null | grep -v 11 | head -1 || true)
[ -n "$W11" ] || { echo "No Windows 11 ISO in $ISO"; exit 1; }
log "Windows 11 ISO: $W11"
[ -n "$W10" ] && log "Windows 10 ISO: $W10" || log "No Windows 10 ISO - pen drives will offer Windows 11 only"

rm -rf "$W/x" "$OUT"
mkdir -p "$W/x" "$OUT/sources" "$OUT/db/images" "$OUT/db/office"

extract() { # iso dir
  7z x -y -bso0 -bsp0 -o"$2" "$1" bootmgr bootmgr.efi 'boot' 'efi' 'sources/boot.wim' 'sources/install.wim' 'sources/install.esd' -r- >/dev/null
}
log "Extracting the Windows 11 ISO"
extract "$W11" "$W/x/w11"
cp -r "$W/x/w11/bootmgr" "$W/x/w11/bootmgr.efi" "$W/x/w11/boot" "$W/x/w11/efi" "$OUT/"

log "Boot system: Windows Setup image (index 2) running dbstart.cmd instead of Setup"
wimlib-imagex export "$W/x/w11/sources/boot.wim" 2 "$OUT/sources/boot.wim" --boot >/dev/null
# From the ERP; a copy already in $W is used if the ERP doesn't have them yet.
for f in dbstart.cmd winpeshl.ini; do
  curl -fsSL -o "$W/$f.dl" "$ERP/q/usb-files/$f" && mv "$W/$f.dl" "$W/$f" || rm -f "$W/$f.dl"
  [ -s "$W/$f" ] || { echo "Missing $f (not on $ERP and no copy in $W)"; exit 1; }
done
wimlib-imagex update "$OUT/sources/boot.wim" 1 >/dev/null <<CMDS
add $W/dbstart.cmd /Windows/System32/dbstart.cmd
add $W/winpeshl.ini /Windows/System32/winpeshl.ini
CMDS
log "Tools in the boot system:"
wimlib-imagex dir "$OUT/sources/boot.wim" 1 --path=/Windows/System32 | grep -i -E '/(dism|bcdboot|diskpart|wmic|drvload|wpeutil|wpeinit|reg|robocopy|find|findstr|cmd)\.exe$|dbstart|winpeshl' | sed 's|.*/||' | tr '\n' ' '; echo

HEAD=""
pro_image() { # dir tag
  local f="$1/sources/install.wim"; [ -f "$f" ] || f="$1/sources/install.esd"
  local idx name build
  idx=$(wimlib-imagex info "$f" | awk '/^Index:/{i=$2} /^Name:/{sub(/^Name: */,""); if ($0 ~ /^Windows 1[01] Pro$/ && !f) {print i; f=1}}')
  [ -n "$idx" ] || { echo "No 'Pro' edition in $f"; exit 1; }
  name=$(wimlib-imagex info "$f" "$idx" | sed -n 's/^Name: *//p' | head -1)
  build=$(wimlib-imagex info "$f" "$idx" | awk '/^Build:/{b=$2} /^Service Pack Build:/{s=$4} END{print b (s!=""?"."s:"")}')
  log "Exporting $name (build $build) - this is the slow part"
  wimlib-imagex export "$f" "$idx" "$W/$2.wim" --compress=LZX --threads=4 >/dev/null
  wimlib-imagex split "$W/$2.wim" "$OUT/db/images/$2.swm" 3800 >/dev/null
  rm -f "$W/$2.wim"
  HEAD="$HEAD# image $2 $name $build"$'\n'
}
pro_image "$W/x/w11" win11pro
rm -rf "$W/x/w11"
if [ -n "$W10" ]; then
  log "Extracting the Windows 10 ISO"
  7z x -y -bso0 -bsp0 -o"$W/x/w10" "$W10" 'sources/install.wim' 'sources/install.esd' -r- >/dev/null
  pro_image "$W/x/w10" win10pro
  rm -rf "$W/x/w10"
fi

log "Chrome and the Office Deployment Tool"
curl -fsSL -o "$OUT/db/chrome.msi" https://dl.google.com/dl/chrome/install/googlechromestandaloneenterprise64.msi
curl -fsSL -o "$OUT/db/office/setup.exe" https://officecdn.microsoft.com/pr/wsus/setup.exe

BIG=$(find "$OUT" -type f -size +4095M | head -1)
[ -z "$BIG" ] || { echo "File too big for FAT32: $BIG"; exit 1; }

( cd "$OUT"
  printf '# built %s\n%s' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$HEAD"
  find . -type f ! -name manifest.txt ! -name sha256.txt -printf '%s %P\n' | sort -k2
) > "$W/manifest.txt"
log "Checksums"
( cd "$OUT" && find . -type f ! -name manifest.txt ! -name sha256.txt -printf '%P\0' | sort -z | xargs -0 sha256sum ) > "$W/sha256.txt"
mv "$W/sha256.txt" "$OUT/sha256.txt"
mv "$W/manifest.txt" "$OUT/manifest.txt"

log "Swapping in the new bundle"
rm -rf "$ROOT/www/bundle.old"
[ -d "$LIVE" ] && mv "$LIVE" "$ROOT/www/bundle.old"
mv "$OUT" "$LIVE"
rm -rf "$ROOT/www/bundle.old" "$W/x"
log "Done: $(awk '/^[0-9]/{s+=$1} END{printf "%.1f GB", s/1e9}' "$LIVE/manifest.txt")"
cat "$LIVE/manifest.txt" | head -5
