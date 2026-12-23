#!/usr/bin/env bash
# Import the #144 oriented rigs into BlenderDMX and check them.
# Usage: run_blenderdmx.sh <out dir>
# Needs: the bpy wheel from requirements.txt on PATH's python, git and npx.
# BlenderDMX is pinned to the v2.3.2 release commit and installed into a
# throwaway Blender user directory. No DMX, Art-Net or network output is
# enabled; only the MVR importer runs.
# Exit 2 means the receiver did not run (never a pass).
set -euo pipefail
out=$(mkdir -p "$1" && cd "$1" && pwd)
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
tag=v2.3.2
commit=0928495a92a33ff1c4c2a4036d90f0c84669d3e8

if ! python -I -c 'import bpy' 2>/dev/null; then
  echo "BlenderDMX receiver: not run (python cannot import bpy). This is not a pass." >&2
  exit 2
fi
src="$out/blender-dmx"
if [ ! -d "$src/.git" ]; then
  git clone --quiet --depth 1 --branch "$tag" https://github.com/open-stage/blender-dmx "$src" \
    || { echo "BlenderDMX receiver: not run (could not fetch $tag). This is not a pass." >&2; exit 2; }
fi
got=$(git -C "$src" rev-parse HEAD)
[ "$got" = "$commit" ] || { echo "BlenderDMX $tag is $got, expected $commit" >&2; exit 1; }
git -C "$src" archive --format=zip -o "$out/blender_dmx-$tag.zip" "$commit"

export BLENDER_USER_RESOURCES="$out/blender-user"
mkdir -p "$BLENDER_USER_RESOURCES"
python -I "$here/install_blenderdmx.py" "$out/blender_dmx-$tag.zip"

(cd "$repo" && npx tsx scripts/receiving/mvr-fixtures.ts "$out/mvr")
mkdir -p "$out/readback"
for f in "$out"/mvr/*.mvr; do
  b=$(basename "$f" .mvr)
  python -I "$here/blenderdmx_readback.py" -- "$f" "$out/readback/$b.json" > "$out/readback/$b.log" 2>&1 \
    || { cat "$out/readback/$b.log" >&2; exit 1; }
done
python -I "$here/check_blenderdmx.py" "$out/mvr" "$out/readback" "$out/blenderdmx.json" \
  --expect "$repo/docs/receiving/2026-12-09-blenderdmx.json"
