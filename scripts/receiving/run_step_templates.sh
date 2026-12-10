#!/usr/bin/env bash
# Build-sheet STEP readback per part (#148). NOT a receiver run: no STEP
# receiving application is approved yet (docs/receiving-tools.md).
#   bash scripts/receiving/run_step_templates.sh <out dir> [--expect docs/receiving/<date>-step-templates.json]
# Needs Node (npm ci) and `python` with scripts/cad-validate-requirements.txt
# (cadquery-ocp 7.9.3.1.1, the cad-readback environment).
set -euo pipefail
out=${1:?out dir}
shift
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
mkdir -p "$out"
cd "$root"
# 1. The real build-sheet route in the local workers pool writes worker/receiver/.out/buildsheet-step.json.
npx vitest run -c vitest.step-receiver.config.ts -u
cp worker/receiver/.out/buildsheet-step.json "$out/buildsheet-step.json"
node -e 'const v=(m)=>JSON.parse(require("fs").readFileSync("node_modules/"+m+"/package.json","utf8")).version;console.log(JSON.stringify({node:process.version,workerd:v("workerd"),vitestPoolWorkers:v("@cloudflare/vitest-pool-workers"),vitest:v("vitest")}))' > "$out/runtime.json"
# 2. The existing cad-readback template fixtures, for the byte-level comparison.
node --import tsx scripts/export-validation/templates.ts "$out/templates" >/dev/null
# 3. Per-part OpenCascade readback, controls and the dated-record drift check.
python -I "$here/check_step_templates.py" "$out/buildsheet-step.json" "$out/templates" "$out/record.json" --self-test "$@"
