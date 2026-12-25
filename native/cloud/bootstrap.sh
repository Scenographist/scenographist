#!/bin/sh
# First program on a rented node (#447). It fetches one worker bundle, checks
# its size and digest, and only then unpacks it and starts the agent. The agent
# is what enrols, so an altered bundle never reaches enrolment.
#
# SCENOGRAPHIST_BUNDLE_URL     time-limited link to one object
# SCENOGRAPHIST_BUNDLE_SHA256  64 lowercase hex digits
# SCENOGRAPHIST_BUNDLE_BYTES   exact size
# SCENOGRAPHIST_BUNDLE_ROOT    folder to create; must not exist
#
# It never prints the link, because the link grants access.
set -eu
umask 077
fail() { echo "bootstrap: $1" >&2; exit 1; }

url=${SCENOGRAPHIST_BUNDLE_URL:-} want=${SCENOGRAPHIST_BUNDLE_SHA256:-} size=${SCENOGRAPHIST_BUNDLE_BYTES:-} root=${SCENOGRAPHIST_BUNDLE_ROOT:-}
unset SCENOGRAPHIST_BUNDLE_URL
[ -n "$url" ] && [ -n "$root" ] || fail 'bundle link and folder are required'
case $want in *[!0-9a-f]*) fail 'invalid digest';; esac
[ "${#want}" -eq 64 ] || fail 'invalid digest'
case $size in ''|0*|*[!0-9]*) fail 'invalid size';; esac
[ ! -e "$root" ] || fail 'bundle folder already exists'

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
# The link goes in through standard input, so other users cannot list it.
# Redirects are not followed.
printf 'url = "%s"\n' "$url" | curl --config - --fail --silent --max-time "${SCENOGRAPHIST_BUNDLE_TIMEOUT:-600}" --max-filesize "$size" --output "$work/bundle.tar" || fail 'download failed'
[ "$(wc -c < "$work/bundle.tar")" -eq "$size" ] || fail 'bundle size differs'
got=$(sha256sum "$work/bundle.tar")
[ "${got%% *}" = "$want" ] || fail 'bundle digest differs'

mkdir -p "$(dirname "$root")"
mkdir "$root"
tar -xf "$work/bundle.tar" -C "$root" --no-same-owner
[ -x "$root/bin/agent" ] || fail 'bundle has no agent'
rm -rf "$work"
trap - EXIT
exec "$root/bin/agent" "$@"
