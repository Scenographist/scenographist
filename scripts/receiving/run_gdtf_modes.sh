#!/usr/bin/env bash
# GDTF multi-mode and fixture-identity probes (#144/#148) with the pinned
# BlenderDMX receiver: gdtf_modes.py (modes, channels, patch) and
# mvr_identity.py (UUID, name, rename, reorder, replacement, re-import).
# Usage: run_gdtf_modes.sh <out dir>
# Needs: the bpy wheel from requirements.txt and pygdtf from
# scripts/mvr/requirements.txt on PATH's python, git and npx.
# Installs BlenderDMX v2.3.2 (commit-checked) into a throwaway Blender user
# directory under <out>, as run_blenderdmx.sh does. Only the MVR importer runs;
# no DMX, Art-Net or network output is enabled.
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

(cd "$repo" && npx tsx scripts/receiving/gdtf-modes-fixture.ts "$out/mvr")
python -I "$here/gdtf_modes.py" probes "$out/mvr/multimode-flat.mvr" "$out/mvr"
for f in "$out"/mvr/*.mvr; do
  b=$(basename "$f" .mvr)
  python -I "$here/blenderdmx_modes.py" -- "$f" "$out/mvr/$b.json" > "$out/mvr/$b.log" 2>&1 \
    || { cat "$out/mvr/$b.log" >&2; exit 1; }
done
python -I "$here/gdtf_modes.py" check "$out/mvr" "$out/gdtf-modes.json"

(cd "$repo" && npx tsx scripts/receiving/mvr-identity-fixture.ts "$out/identity")
for f in "$out"/identity/identity-*.mvr; do
  b=$(basename "$f" .mvr)
  python -I "$here/blenderdmx_modes.py" -- "$f" "$out/identity/$b.json" > "$out/identity/$b.log" 2>&1 \
    || { cat "$out/identity/$b.log" >&2; exit 1; }
done
for form in "" -flat; do
  for k in edited replaced; do
    python -I "$here/blenderdmx_reimport.py" -- "$out/identity/identity-base$form.mvr" \
      "$out/identity/identity-$k$form.mvr" "$out/identity/reimport-$k$form.json" > "$out/identity/reimport-$k$form.log" 2>&1 \
      || { cat "$out/identity/reimport-$k$form.log" >&2; exit 1; }
  done
done
python -I "$here/mvr_identity.py" "$out/identity" "$out/mvr-identity.json"
