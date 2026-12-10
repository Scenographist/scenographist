#!/bin/bash
# Read-only cache-header audit (#157): a GET, then a conditional GET with the returned ETag.
# Usage: scripts/device/cache-headers.sh <origin> <path>...   (no cookies, no writes; safe against a deployed origin)
origin=$1; shift
printf '| Path | Status | Cache-Control | ETag | Conditional GET | Body bytes on revalidation |\n| --- | --- | --- | --- | --- | --- |\n'
for p in "$@"; do
  h=$(curl -s -D - -o /dev/null "$origin$p")
  status=$(echo "$h" | head -1 | awk '{print $2}')
  cc=$(echo "$h" | grep -i '^cache-control:' | cut -d' ' -f2- | tr -d '\r')
  etag=$(echo "$h" | grep -i '^etag:' | cut -d' ' -f2- | tr -d '\r')
  if [ -n "$etag" ]; then
    read code size < <(curl -s -o /dev/null -w '%{http_code} %{size_download}' -H "If-None-Match: $etag" "$origin$p")
  else code='no ETag'; size='-'; fi
  echo "| \`$p\` | $status | \`${cc:-none}\` | ${etag:+present} | $code | $size |"
done
