#!/usr/bin/env bash
# Receiving-tool readback in Blender (#148).
#   bash scripts/receiving/run.sh <export-fixtures dir> <out dir>
# Needs `blender` (Ubuntu 24.04 package, 4.0.2) on PATH and `python` with
# bpy==5.3.1 (scripts/receiving/requirements.txt). Writes one readback per
# tool and file, then record.json, and fails on any geometry mismatch or a
# negative control that is not rejected.
set -euo pipefail
fixtures=${1:?export-fixtures dir}
out=${2:?out dir}
here=$(cd "$(dirname "$0")" && pwd)
c="$fixtures/contracts"
mkdir -p "$out"
b4() { blender -b --factory-startup --python "$here/blender_readback.py" -- "$1" "$c/$2" "$out/$3.json"; }
b5() { python "$here/blender_readback.py" -- "$1" "$c/$2" "$out/$3.json"; }
b4 gltf engine/scene.glb blender4-scene-glb
b4 gltf engine/collision.glb blender4-collision-glb
b4 dxf stage/layout.dxf blender4-layout-dxf
b5 gltf engine/scene.glb blender5-scene-glb
b5 gltf engine/collision.glb blender5-collision-glb
b5 usd previs/scene.usda blender5-previs-usd
python "$here/check_blender.py" --self-test "$c/scene-snapshot.json" "$out/record.json" \
  "$out"/blender4-*.json "$out"/blender5-*.json
