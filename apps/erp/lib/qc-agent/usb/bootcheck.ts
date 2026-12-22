// boot-check.ps1 (2026-12-22) -- for a laptop that won't start from the DB pen
// drive (a T460 dropping back to its F12 menu). Typed on the laptop's old
// Windows with the stick plugged in:
//   irm https://erp.digitalbluez.com/q/usb-files/boot-check.ps1 | iex
// It only READS and prints: the laptop's BIOS and boot mode, how the stick is
// made (partition, format, cluster), the stick's boot files (size + start of
// their SHA-256, to compare with the office server's bundle) and the BIOS's own
// boot entries. Nothing is written, sent or left on the laptop.
//
// Windows PowerShell 5.1, ASCII, no backticks, no dollar-brace.

const BOOTCHECK = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
function Say($t, $c) { if (-not $c) { $c = 'White' }; Write-Host ('  ' + $t) -ForegroundColor $c }
Say ''
Say 'DB pen drive boot check - reads only, changes nothing.' Cyan
$bios = Get-CimInstance Win32_BIOS
$cs = Get-CimInstance Win32_ComputerSystem
$bd = ''; try { $bd = $bios.ReleaseDate.ToString('yyyy-MM-dd') } catch {}
Say ('Laptop: ' + $cs.Manufacturer + ' ' + $cs.Model + ' | BIOS ' + $bios.SMBIOSBIOSVersion + ' ' + $bd)
$sb = 'unknown'; try { $sb = '' + (Confirm-SecureBootUEFI -ErrorAction Stop) } catch {}
Say ('Windows started in: ' + $env:firmware_type + ' | Secure Boot on: ' + $sb)
$vols = @(Get-Volume | Where-Object { $_.FileSystemLabel -eq 'DBPENDRIVE' })
if (-not $vols.Count) { Say 'No DB pen drive found. Plug it in and run the line again.' Yellow }
foreach ($v in $vols) {
  $L = '' + $v.DriveLetter + ':'
  $p = Get-Partition -DriveLetter $v.DriveLetter
  $d = Get-Disk -Number $p.DiskNumber
  $cl = (Get-CimInstance Win32_Volume | Where-Object { $_.DriveLetter -eq $L }).BlockSize
  Say ('Stick: ' + $d.FriendlyName + ' | ' + [math]::Round($d.Size / 1GB) + ' GB | ' + $d.PartitionStyle + ' | ' + $d.BusType + ' | partitions: ' + @(Get-Partition -DiskNumber $d.Number).Count)
  Say ('Partition: ' + [math]::Round($p.Size / 1GB, 1) + ' GB | MBR type ' + $p.MbrType + ' | starts at ' + $p.Offset + ' | active ' + $p.IsActive)
  Say ('Format: ' + $v.FileSystem + ' | cluster ' + $cl + ' bytes | health ' + $v.HealthStatus)
  # Pen drives made since 2026-12-22 carry db\sha256.txt (the office server's
  # checksums): with it, each boot file is checked as OK / WRONG.
  $sums = @{}
  $sp = Join-Path ($L + '\') 'db\sha256.txt'
  if (Test-Path $sp) { foreach ($ln in (Get-Content $sp)) { if ($ln.Length -gt 66) { $sums[$ln.Substring(66)] = $ln.Substring(0, 64).ToLower() } } }
  $wrong = 0
  foreach ($f in @('efi\boot\bootx64.efi', 'bootmgr.efi', 'efi\microsoft\boot\bcd', 'boot\bcd', 'sources\boot.wim')) {
    $fp = Join-Path ($L + '\') $f
    $key = $f -replace '\\', '/'
    if (Test-Path $fp) {
      $it = Get-Item $fp -Force
      $h = ''
      if ($it.Length -lt 50MB -or $sums.ContainsKey($key)) { $h = (Get-FileHash $fp -Algorithm SHA256).Hash.ToLower() }
      if ($sums.ContainsKey($key)) {
        if ($h -eq $sums[$key]) { Say ($f + ': OK') Green } else { Say ($f + ': WRONG (' + $h.Substring(0, 12) + ')') Red; $wrong++ }
      } else { Say ($f + ': ' + $it.Length + ' ' + $(if ($h) { $h.Substring(0, 12) } else { '' })) }
    } else { Say ($f + ': MISSING') Red; $wrong++ }
  }
  if ($wrong) { Say 'This pen drive lost data: it is fake (smaller than it says) or faulty. Use another one.' Red }
}
Say 'Boot entries the BIOS has:'
$fw = @(bcdedit /enum firmware 2>&1 | Out-String -Stream)
if (($fw -join ' ') -match 'denied|not recognized') { Say '  (run PowerShell as administrator to see these)' Yellow }
else { foreach ($ln in $fw) { if ("$ln" -match '^description\s+(.+)$') { Say ('  ' + $matches[1]) } } }
Say ''
Say 'Done. Take a photo of this window and send it.' Green
`

export function buildBootCheckScript(): string {
  return BOOTCHECK.replace(/\r?\n/g, '\r\n')
}
