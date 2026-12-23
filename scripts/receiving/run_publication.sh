#!/usr/bin/env bash
# Frozen-take publication readback (#145), offline. Writes the local file drop
# for each synthetic fixture and reads it back independently (pygltflib):
#   - the delivered GLB against the frozen take, Y up and Z up, with self-tests;
#   - the mock receiver's hand-off against the same expectation;
#   - the live scene edited after the freeze, which must show discrepancies.
#   - with --blender, the same GLB imported by Blender (bpy 5.3.1, the #148
#     receiver) with its default glTF options, then compared Z up, material
#     read per face. This is receiver evidence, not #145's named-editor acceptance.
# Writes <out>/<fixture>/ (the drop) and <out>/<fixture>-*.json (comparisons).
#   bash scripts/receiving/run_publication.sh <out dir> [--blender]
# Needs node (npx tsx) and python with scripts/receiving/publication-requirements.txt
# (and scripts/receiving/requirements.txt for --blender).
set -euo pipefail
out=${1:?out dir}
blender=${2:-}
here=$(cd "$(dirname "$0")" && pwd)
fixtures="$here/../../tests/fixtures/publication"
check() { python "$here/check_publication.py" "$@"; }
for name in frozen-take variants; do
  drop="$out/$name"
  npx tsx "$here/publication-fixture.ts" "$drop" "$fixtures/$name.json"
  for frame in y-up-right z-up-right; do
    check "$drop" "$fixtures/$name.json" "$out/$name-glb-$frame.json" --frame "$frame" --self-test
  done
  check "$drop" "$fixtures/$name.json" "$out/$name-handoff-z-up.json" --frame z-up-right --returned "$drop/handoff-z-up.json"
  check "$drop" "$fixtures/$name.json" "$out/$name-handoff-y-up.json" --frame y-up-right --returned "$drop/handoff-y-up.json"
  check "$drop" "$fixtures/$name.json" "$out/$name-live.json" --expect live --negative
  if [ "$blender" = "--blender" ]; then
    python "$here/blender_publication_readback.py" -- "$drop/files/engine/scene.glb" "$out/$name-blender.json"
    check "$drop" "$fixtures/$name.json" "$out/$name-blender-check.json" --frame z-up-right --returned "$out/$name-blender.json" --self-test
  fi
done
