#!/usr/bin/env bash
# Drop apt sources that point at packages.microsoft.com.
# GitHub's Ubuntu images ship that repository. This project installs Blender,
# Chromium dependencies, and the other CI packages from the Ubuntu archive.
# apt-get update fails the job when the unused Microsoft source answers 403.
set -euo pipefail
dir="${1:-/etc/apt/sources.list.d}"
if [[ ! -d "$dir" ]]; then
  exit 0
fi
shopt -s nullglob
removed=0
for file in "$dir"/*; do
  [[ -f "$file" ]] || continue
  if grep -q 'packages\.microsoft\.com' "$file"; then
    if [[ -w "$file" ]]; then
      rm -f "$file"
    else
      sudo rm -f "$file"
    fi
    removed=$((removed + 1))
  fi
done
echo "Removed ${removed} apt source(s) for packages.microsoft.com"
