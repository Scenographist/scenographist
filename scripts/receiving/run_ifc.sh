#!/usr/bin/env bash
# IFC file-validity readback of the #140 contract scene (#148). NOT a receiver
# run: no IFC receiving application is approved yet (docs/receiving-tools.md).
#   bash scripts/receiving/run_ifc.sh <out dir> [--expect docs/receiving/<date>-ifc-file-validity.json]
# Needs Node (npm ci) and `python` with scripts/export-validate-requirements.txt
# (IfcOpenShell 0.9.0.post1, the export-parsers environment).
set -euo pipefail
out=${1:?out dir}
shift
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
mkdir -p "$out"
node --import tsx "$root/scripts/export-fixtures.ts" "$out/fixtures" >/dev/null
node --import tsx "$here/ifc-fixture.ts" "$out/fixtures/contracts" "$out/ifc"
python -I "$here/check_ifc.py" "$out/fixtures/contracts" "$out/ifc" "$out/record.json" --self-test "$@"
