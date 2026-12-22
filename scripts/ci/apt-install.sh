#!/usr/bin/env bash
# Install Ubuntu packages in CI without waiting out a slow mirror.
#   bash scripts/ci/apt-install.sh <package>...
#
# GitHub's Ubuntu images read /etc/apt/apt-mirrors.txt, Azure's mirror first and
# archive.ubuntu.com next. apt moves on when a mirror fails, never when it is
# slow. The Azure mirror sometimes slows to a crawl after a normal start: the
# Blender install took 9 to 15 minutes in 5 of 32 runs on 22 December 2026, and
# 25 to 120 seconds in the rest. So the first download has a time limit. If it
# runs out, the Azure mirror is dropped and the download continues from the
# archive. Finished packages are kept, and apt checks every package against the
# signed index whichever mirror sent it.
set -euo pipefail
[[ $# -gt 0 ]] || { echo "usage: apt-install.sh <package>..." >&2; exit 2; }
limit="${APT_FIRST_LIMIT_SECONDS:-180}"
mirrors="${APT_MIRRORS_FILE:-/etc/apt/apt-mirrors.txt}"

bash "$(dirname "${BASH_SOURCE[0]}")/drop-microsoft-apt.sh" "${APT_SOURCES_DIR:-/etc/apt/sources.list.d}"

# download [limit in seconds] : both steps share one limit.
download() {
  sudo ${1:+timeout --kill-after=10 "$1"} \
    bash -c 'apt-get update && apt-get install -y --no-install-recommends --download-only "$@"' apt "${packages[@]}"
}

packages=("$@")
if ! download "$limit"; then
  if [[ -f "$mirrors" ]] && grep -q 'azure\.archive\.ubuntu\.com' "$mirrors" && grep -qv 'azure\.archive\.ubuntu\.com' "$mirrors"; then
    echo "::warning::The first package download failed or passed ${limit} s; continuing without the Azure mirror."
    sudo sed -i '/azure\.archive\.ubuntu\.com/d' "$mirrors"
  else
    echo "::warning::The first package download failed or passed ${limit} s; trying once more."
  fi
  download
fi
sudo apt-get install -y --no-install-recommends "${packages[@]}"
