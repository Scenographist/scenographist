#!/usr/bin/env bash
# Receiving-tool readback in Blender (#148).
#   bash scripts/receiving/run.sh <export-fixtures dir> <out dir>
# Needs `blender` (Ubuntu 24.04 package, 4.0.2) on PATH and `python` with
# bpy==5.3.1 (scripts/receiving/requirements.txt). Writes one readback per
# tool and file, then record.json, and fails on any geometry mismatch, a
# negative control that is not rejected, or an expected import that is absent
# or repeated (check_blender.py, EXPECTED_IMPORTS). A failed import does not
# stop the run: the other readbacks and record.json are still written, so the
# record names what is missing and the partial diagnostics are kept (#481).
set -euo pipefail
shopt -s nullglob
fixtures=${1:?export-fixtures dir}
out=${2:?out dir}
here=$(cd "$(dirname "$0")" && pwd)
c="$fixtures/contracts"
mkdir -p "$out"
# A reused out dir must not lend an old readback to an import that fails now.
rm -f "$out"/blender4-*.json "$out"/blender5-*.json "$out/record.json"
failed=0
lost() { echo "import failed: $1 $2 $3 (no readback $4.json)" >&2; failed=1; }
b4() { blender -b --factory-startup --python "$here/blender_readback.py" -- "$1" "$c/$2" "$out/$3.json" || lost "Blender 4" "$@"; }
b5() { python "$here/blender_readback.py" -- "$1" "$c/$2" "$out/$3.json" || lost "Blender 5" "$@"; }
b4 gltf engine/scene.glb blender4-scene-glb
b4 gltf engine/collision.glb blender4-collision-glb
b4 dxf stage/layout.dxf blender4-layout-dxf
b5 gltf engine/scene.glb blender5-scene-glb
b5 gltf engine/collision.glb blender5-collision-glb
b5 usd previs/scene.usda blender5-previs-usd
python "$here/check_blender.py" --self-test "$c/scene-snapshot.json" "$out/record.json" \
  "$out"/blender4-*.json "$out"/blender5-*.json || failed=1
exit "$failed"
