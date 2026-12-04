#!/bin/bash
# Driver library sync, on the office server (cron every 10 minutes).
# For each driver_library row still 'pending': download that exact file from
# the maker's own HTTPS host, check its SHA-1 / SHA-256, store it in
# /srv/pendrive/www/driverlib/pool/<vendor>/<file>. Then rewrite the per-model
# lists (models/<vendor>-<KEY>.txt, Windows paths, CRLF -- read by the pen
# drive's deploy.cmd) and manifest.txt ("<bytes> db/driverlib/<path>", read by
# the pen-drive writer). Served by the pendrive-files nginx, signed links only.
set -uo pipefail
exec 9>/tmp/driverlib-sync.lock
flock -n 9 || exit 0
LIB=/srv/pendrive/www/driverlib
sql() { docker exec -i supabase-db psql -U supabase_admin -d postgres -At -F '|' -v ON_ERROR_STOP=1 -c "$1"; }
mkdir -p "$LIB/pool" "$LIB/models"

sql "select id, vendor, file, url, hash from driver_library where status = 'pending' and attempts < 5 order by created_at limit 25" |
while IFS='|' read -r id vendor file url hash; do
  [ -n "$id" ] || continue
  host=$(printf '%s' "$url" | sed -n 's|^https://\([^/]*\)/.*|\1|p' | tr 'A-Z' 'a-z')
  case "$vendor:$host" in
    lenovo:download.lenovo.com|lenovo:pcsupport.lenovo.com|hp:*hp.com|dell:downloads.dell.com|dell:dl.dell.com) ;;
    *) sql "update driver_library set status='failed', error='not a maker download host', attempts=attempts+1 where id='$id'" >/dev/null; continue ;;
  esac
  case "$file" in *[!A-Za-z0-9._-]*|'') sql "update driver_library set status='failed', error='bad file name' where id='$id'" >/dev/null; continue ;; esac
  dest="$LIB/pool/$vendor/$file"
  mkdir -p "$LIB/pool/$vendor"
  sum() { if [ ${#hash} -eq 40 ]; then sha1sum "$1"; else sha256sum "$1"; fi | cut -d' ' -f1 | tr 'a-f' 'A-F'; }
  if [ ! -f "$dest" ] || [ "$(sum "$dest")" != "$hash" ]; then
    rm -f "$dest.part"
    if ! curl -fsSL --proto '=https' --max-filesize 4000000000 --retry 3 --connect-timeout 20 -o "$dest.part" "$url"; then
      rm -f "$dest.part"
      sql "update driver_library set attempts=attempts+1, error='download failed', status=case when attempts+1>=5 then 'failed' else 'pending' end where id='$id'" >/dev/null
      continue
    fi
    if [ "$(sum "$dest.part")" != "$hash" ]; then
      rm -f "$dest.part"
      sql "update driver_library set attempts=attempts+1, error='checksum did not match', status=case when attempts+1>=5 then 'failed' else 'pending' end where id='$id'" >/dev/null
      continue
    fi
    mv "$dest.part" "$dest"
  fi
  size=$(stat -c %s "$dest")
  sql "update driver_library set status='stored', size=$size, stored_at=now(), error=null where id='$id'" >/dev/null
  echo "[$(date +%F' '%T)] stored $vendor/$file ($size bytes)"
done

# Per-model lists + manifest, rebuilt from what is stored.
tmp=$(mktemp -d)
sql "select vendor || '-' || model_key, vendor, file from driver_library where status = 'stored' order by 1, 3" |
while IFS='|' read -r vk vendor file; do
  [ -n "$vk" ] && [ -f "$LIB/pool/$vendor/$file" ] && printf 'pool\\%s\\%s\r\n' "$vendor" "$file" >> "$tmp/$vk.txt"
done
rm -rf "$LIB/models.new"; mkdir -p "$LIB/models.new"
cp "$tmp"/*.txt "$LIB/models.new/" 2>/dev/null || true
rm -rf "$LIB/models.old"; mv "$LIB/models" "$LIB/models.old"; mv "$LIB/models.new" "$LIB/models"; rm -rf "$LIB/models.old" "$tmp"
( cd "$LIB" && printf '# built %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  find pool models -type f ! -name '*.part' | sort | while read -r p; do printf '%s db/driverlib/%s\n' "$(stat -c %s "$p")" "$p"; done ) > "$LIB/manifest.new" && mv "$LIB/manifest.new" "$LIB/manifest.txt"
