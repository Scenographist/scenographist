#!/usr/bin/env bash
# Godot 4.7.2 headless receiver run of the engine packages (#377).
#   GODOT=/path/to/Godot_v4.7.2-stable_linux.x86_64 bash scripts/receiving/run_godot.sh <out dir>
# Needs Node (npm ci), python3 and the official Godot 4.7.2 Linux x86_64 build:
#   https://github.com/godotengine/godot-builds/releases/download/4.7.2-stable/Godot_v4.7.2-stable_linux.x86_64.zip
#   SHA-512 9aa00f7a605200940bce3027a567b782f49bd8e940dd06ae9e987bd65aee1b1467edd56ed84fcdcbdd44354bf613bdbb4e5d2913e925850368e150c59ed54c65
# Writes the packages, a temporary Godot project, the readback, the walk and
# record.json. Exit 2 means the receiver did not run (never a pass).
set -euo pipefail
out=${1:?out dir}
godot=${GODOT:-godot}
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
if ! command -v "$godot" >/dev/null 2>&1; then
  echo "Godot receiver: not run (no Godot binary at '$godot'; set GODOT). This is not a pass." >&2
  exit 2
fi
version=$("$godot" --headless --version 2>/dev/null | tail -n 1 || true)
case "$version" in
  4.7.2.stable.official.*) ;;
  *) echo "Godot receiver: not run (Godot 4.7.2 official is required, found: ${version:-none}). This is not a pass." >&2; exit 2 ;;
esac
rm -rf "$out"
mkdir -p "$out"
node --import tsx "$root/scripts/export-fixtures.ts" "$out/fixtures" >/dev/null
node --import tsx "$here/godot-fixture.ts" "$out/fixtures/contracts" "$out/packages"
project="$out/project"
mkdir -p "$project"
printf 'config_version=5\n\n[application]\n\nconfig/name="Scenographist receiver"\n' > "$project/project.godot"
cp -r "$out/packages/contract" "$out/packages/walk" "$out/packages/lod" "$project/"
cp "$here/godot_readback.gd" "$here/godot_walk.gd" "$project/"
# Default import settings: no .import file is supplied, so Godot writes its own.
"$godot" --headless --path "$project" --import >"$out/import.log" 2>&1
files=()
for c in contract walk lod; do for t in godot4 ue5; do for f in collision scene; do
  files+=("res://$c/$t/engine/$f.glb")
done; done; done
for instance in instance-a instance-b; do
  files+=("res://lod/godot4/engine/lods/${instance}_lod1.glb")
done
"$godot" --headless --path "$project" -s godot_readback.gd -- "$(cd "$out" && pwd)/readback.json" "${files[@]}" >"$out/readback.log" 2>&1
"$godot" --headless --path "$project" -s godot_walk.gd -- "$(cd "$out" && pwd)/walk.json" res://walk/godot4/engine/collision.glb >"$out/walk.log" 2>&1
GODOT_SHA256=$(sha256sum "$(command -v "$godot")" | cut -d' ' -f1) python3 -I "$here/check_godot.py" "$out/packages" "$project" "$out/readback.json" "$out/walk.json" "$out/record.json" --self-test
