#!/usr/bin/env bash
# Independent geometry checks of one checkout. Usage: GODOT=<4.7.2 binary> PYTHON=<python with requirements.txt> run.sh TREE OUT
# TREE is any checkout with its node_modules; OUT must not exist. Every check runs; the exit code is 1 if any failed.
# A receiver that is missing counts as a failure, never as a pass.
set -uo pipefail
tree=$(cd "$1" && pwd); mkdir "$2" || exit 2; out=$(cd "$2" && pwd); here=$(cd "$(dirname "$0")" && pwd); py=${PYTHON:-python3}
cd "$tree"; tsx="node --import tsx"; export PYTHONDONTWRITEBYTECODE=1
step() { local name=$1; shift; "$@" >"$out/$name.log" 2>&1; local code=$?; echo "$name $code" >>"$out/steps"; echo "$([ $code = 0 ] && echo ok || echo FAILED)  $name  $(tail -n 1 "$out/$name.log" | cut -c1-200)"; }
walls="$out/walls"; mkdir -p "$walls" "$out/exchange" "$out/usdz"
step cases "$py" "$here/cases.py" "$walls/cases.json"
step write-walls $tsx "$here/emit.ts" "$tree" "$walls/cases.json" "$walls"
step exchange-scene "$py" "$here/exchange_scene.py" "$out/exchange"
step write-exchange $tsx "$here/exchange.ts" "$tree" "$out/exchange"
khronos() { node -e 'import("gltf-validator").then(async({default:v})=>{const fs=require("fs");let n=0,bad=0;for(const f of fs.globSync(process.argv[1]+"/{walls/*,exchange}/{scene,collision}.glb")){const r=await v.validateBytes(new Uint8Array(fs.readFileSync(f)));n++;if(r.issues.numErrors+r.issues.numWarnings){bad++;console.log(f,r.issues.messages[0].code)}}console.log(`gltf-validator ${v.version()}: ${n} files, ${bad} with errors or warnings`);process.exit(bad||!n?1:0)})' "$out"; }
godot() {
  local p="$walls/godot"; mkdir "$p"; printf 'config_version=5\n' >"$p/project.godot"; cp "$here/godot_probe.gd" "$p/"
  for d in "$walls"/*/; do [ -f "$d/collision.glb" ] && mkdir "$p/$(basename "$d")" && cp "$d/collision.glb" "$p/$(basename "$d")/"; done
  "$py" "$here/godot_probe.py" w "$walls" && "${GODOT:-godot}" --headless --path "$p" --import >/dev/null 2>&1; "${GODOT:-godot}" --version
  "${GODOT:-godot}" --headless --path "$p" -s godot_probe.gd -- "$walls/points.json" "$walls/godot.json" >/dev/null 2>&1; "$py" "$here/godot_probe.py" r "$walls"
}
step walls-glb "$py" "$here/glb_check.py" "$walls/cases.json" "$walls" &
step walls-ifc "$py" "$here/ifc_check.py" "$walls/cases.json" "$walls" &
step khronos khronos & wait
step walls-blender "$py" "$here/blender_read.py" "$walls/cases.json" "$walls" &
step walls-godot godot & wait
step exchange "$py" "$here/exchange_check.py" "$out/exchange"
step random-write $tsx "$here/random_walls.ts" "$tree" "$out/random"
step random-walls "$py" "$here/random_walls_check.py" "$out/random"
step planar-write $tsx "$here/planar.ts" "$tree" "$out/planar.json"
step planar "$py" "$here/planar_check.py" "$out/planar.json"
step round-write $tsx "$here/round.ts" "$tree" "$out/round.json"
step round "$py" "$here/round_check.py" "$out/round.json" --self-test
step usdz-write "$py" "$here/usdz_make.py" "$out/usdz"
step tamper $tsx "$here/tamper.ts" "$tree" "$out/usdz/package.usdz"
! grep -qv ' 0$' "$out/steps"
