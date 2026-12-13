#!/usr/bin/env bash
# Stored-retrieval receiver check (#145/#148), local and file-only.
#   1. worker/receiver/stored-drop.drop.ts, in the local workers pool (D1, R2, routes),
#      builds two frozen takes' engine packages and reads each back through
#      GET /api/exports/:id and GET /api/exports/:id/archive.
#   2. stored_drop.py checks each ZIP against its package's file list and unpacks it.
#      Negative control: take a's list against take b's ZIP must disagree.
#      It first refuses duplicate paths (#490), then joins every id (#491).
#      test_stored_drop.py then alters copies of this run's drop; each must be refused
#      for its named reason.
#   3. publication-fixture.ts --stored seals each take from the retrieved bytes.
#   4. check_publication.py reads the GLB (pygltflib, Z up, --self-test). With --blender,
#      Blender (bpy 5.3.1, the #148 receiver, default glTF options) imports the same
#      bytes, then they are compared with materials read per face.
#   5. Negative control: take a's sealed manifest with take b's retrieved files must be
#      refused on integrity.
#   6. Take a exported again, after the live edits and take b (a new package of the same
#      take): stored_drop.py requires the same take and identical files, and its seal must
#      give take a's publication id and digest.
# Receiver evidence only, not #145's named-editor acceptance.
#   bash scripts/receiving/run_stored_publication.sh <out dir> [--blender]
# Needs node (npx vitest, npx tsx) and python with publication-requirements.txt
# (and requirements.txt for --blender).
set -euo pipefail
out=${1:?out dir}
blender=${2:-}
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
mkdir -p "$out"
(cd "$root" && npx vitest run --config vitest.receiver.config.ts -u)
cp "$root/worker/receiver/.out/stored-drop.json" "$out/stored-drop.json"
python "$here/stored_drop.py" "$out/stored-drop.json" "$out"
STORED_DROP="$out/stored-drop.json" python "$here/test_stored_drop.py"
check() { python "$here/check_publication.py" "$@"; }
for key in a b; do
  rm -rf "$out/$key/drop"
  npx tsx "$here/publication-fixture.ts" "$out/$key/drop" "$out/$key-fixture.json" --stored "$out/$key/archive"
  check "$out/$key/drop" "$out/$key-fixture.json" "$out/$key-glb.json" --frame z-up-right --self-test
  if [ "$blender" = "--blender" ]; then
    python "$here/blender_publication_readback.py" -- "$out/$key/drop/files/engine/scene.glb" "$out/$key-blender.json"
    check "$out/$key/drop" "$out/$key-fixture.json" "$out/$key-blender-check.json" --frame z-up-right --returned "$out/$key-blender.json" --self-test
  fi
done
# Negative control: a's manifest, b's bytes.
rm -rf "$out/mixed" && mkdir -p "$out/mixed"
cp "$out/a/drop/publication.json" "$out/mixed/"
cp -r "$out/b/drop/files" "$out/mixed/files"
if check "$out/mixed" "$out/a-fixture.json" "$out/mixed.json" --frame z-up-right > "$out/mixed.log"; then
  echo "FAIL negative control: take a's manifest accepted take b's retrieved files"; exit 1
fi
grep -q "does not match its listed size and SHA-256" "$out/mixed.log" \
  || { echo "FAIL negative control refused for another reason:"; cat "$out/mixed.log"; exit 1; }
echo "negative control: take a's manifest refuses take b's retrieved files on integrity"
# Take a, exported again: sealed from its own retrieved bytes, it must be the same publication.
rm -rf "$out/again/drop"
npx tsx "$here/publication-fixture.ts" "$out/again/drop" "$out/again-fixture.json" --stored "$out/again/archive"
check "$out/again/drop" "$out/again-fixture.json" "$out/again-glb.json" --frame z-up-right --self-test
pub() { python -c 'import json,sys; m=json.load(open(sys.argv[1])); print(m["publicationId"], m["digest"])' "$1"; }
first=$(pub "$out/a/drop/publication.json"); again=$(pub "$out/again/drop/publication.json")
[ "$first" = "$again" ] || { echo "FAIL take a exported again seals as $again, not $first"; exit 1; }
echo "take a exported again seals to the same publication: $first"
# #316: take a published through the route. Its drop is checked as served, and it
# must be the publication the host sealed from take a's stored bytes.
check "$out/published/drop" "$out/a-fixture.json" "$out/published-glb.json" --frame z-up-right --self-test
if [ "$blender" = "--blender" ]; then
  python "$here/blender_publication_readback.py" -- "$out/published/drop/files/engine/scene.glb" "$out/published-blender.json"
  check "$out/published/drop" "$out/a-fixture.json" "$out/published-blender-check.json" --frame z-up-right --returned "$out/published-blender.json" --self-test
fi
routed=$(pub "$out/published/drop/publication.json")
[ "$routed" = "$first" ] || { echo "FAIL the route published take a as $routed, not $first"; exit 1; }
python -c 'import json,sys; r=json.load(open(sys.argv[1])); assert r["connector"]=="frozen-takes" and r["target"] is None and r["status"]=="applied", r' "$out/published/drop/receipt.json" \
  || { echo "FAIL the route's receipt is not one frozen-takes receipt with no target"; exit 1; }
echo "take a published through the route is the same publication: $routed; receipt frozen-takes, target null"
