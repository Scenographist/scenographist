#!/usr/bin/env bash
# Install Playwright browsers and their Ubuntu packages in CI without waiting out a slow mirror.
#   bash scripts/ci/playwright-install.sh <browser>...
#
# Why: see apt-install.sh. Playwright picks its own package list and downloads and
# installs in one apt command, which must not be stopped halfway. So its packages are
# first downloaded only, with a time limit. If that runs out, the Azure mirror is
# dropped. Then the usual command runs: it installs what is there and fetches the rest.
set -euo pipefail
[[ $# -gt 0 ]] || { echo "usage: playwright-install.sh <browser>..." >&2; exit 2; }
limit="${APT_FIRST_LIMIT_SECONDS:-180}"
mirrors="${APT_MIRRORS_FILE:-/etc/apt/apt-mirrors.txt}"
only="${APT_CONF_DIR:-/etc/apt/apt.conf.d}/99-download-only"
playwright="${PLAYWRIGHT_BIN:-node_modules/.bin/playwright}"

# macOS needs no system packages and has no apt.
if [[ "$(uname -s)" == Darwin ]]; then exec "$playwright" install "$@"; fi

bash "$(dirname "${BASH_SOURCE[0]}")/drop-microsoft-apt.sh" "${APT_SOURCES_DIR:-/etc/apt/sources.list.d}"

# While this file exists apt-get downloads and never installs, so it must not outlive the download.
trap 'sudo rm -f "$only"' EXIT
echo 'APT::Get::Download-Only "true";' | sudo tee "$only" >/dev/null
# timeout runs as root: it could not stop root's apt-get otherwise. sudo resets PATH, which holds node.
if ! sudo env "PATH=$PATH" timeout --kill-after=10 "$limit" "$playwright" install-deps "$@"; then
  if [[ -f "$mirrors" ]] && grep -q 'azure\.archive\.ubuntu\.com' "$mirrors" && grep -qv 'azure\.archive\.ubuntu\.com' "$mirrors"; then
    echo "::warning::The browser package download failed or passed ${limit} s; continuing without the Azure mirror."
    sudo sed -i '/azure\.archive\.ubuntu\.com/d' "$mirrors"
  else
    echo "::warning::The browser package download failed or passed ${limit} s; trying once more."
  fi
fi
sudo rm -f "$only"
"$playwright" install --with-deps "$@"
