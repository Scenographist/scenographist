#!/usr/bin/env bash
# GDTF multi-mode probe (#144/#148) with the pinned BlenderDMX receiver.
# Usage: run_gdtf_modes.sh <out dir>
# Needs: the bpy wheel from requirements.txt and pygdtf from
# scripts/mvr/requirements.txt on PATH's python, git and npx.
# Installs BlenderDMX v2.3.2 (commit-checked) into a throwaway Blender user
# directory under <out>, as run_blenderdmx.sh does. Only the MVR importer runs;
# no DMX, Art-Net or network output is enabled.
set -euo pipefail
out=$(mkdir -p "$1" && cd "$1" && pwd)
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
tag=v2.3.2
commit=0928495a92a33ff1c4c2a4036d90f0c84669d3e8

src="$out/blender-dmx"
if [ ! -d "$src/.git" ]; then
  git clone --quiet --depth 1 --branch "$tag" https://github.com/open-stage/blender-dmx "$src"
fi
got=$(git -C "$src" rev-parse HEAD)
[ "$got" = "$commit" ] || { echo "BlenderDMX $tag is $got, expected $commit" >&2; exit 1; }
git -C "$src" archive --format=zip -o "$out/blender_dmx-$tag.zip" "$commit"
export BLENDER_USER_RESOURCES="$out/blender-user"
mkdir -p "$BLENDER_USER_RESOURCES"
python -I "$here/install_blenderdmx.py" "$out/blender_dmx-$tag.zip"

(cd "$repo" && npx tsx scripts/receiving/gdtf-modes-fixture.ts "$out/mvr")
python -I "$here/gdtf_modes.py" probes "$out/mvr/multimode-flat.mvr" "$out/mvr"
for f in "$out"/mvr/*.mvr; do
  b=$(basename "$f" .mvr)
  python -I "$here/blenderdmx_modes.py" -- "$f" "$out/mvr/$b.json" > "$out/mvr/$b.log" 2>&1 \
    || { cat "$out/mvr/$b.log" >&2; exit 1; }
done
python -I "$here/gdtf_modes.py" check "$out/mvr" "$out/gdtf-modes.json"
