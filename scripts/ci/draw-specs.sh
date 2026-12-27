#!/usr/bin/env bash
# Prints the Playwright specs the Draw input workflow runs, one per line.
# Fails if a spec that opens /draw is not selected here, or if a selected
# spec is missing or no longer opens /draw. Studio Plan tests
# (plan-draw-cancel.spec.ts) open /studio, not /draw: they run in the
# studio-e2e shards of ci.yml, not here.
set -euo pipefail
root="${1:-tests/e2e}"
selected=(brief-speak-sketch.spec.ts draw-control-names.spec.ts draw-fit.spec.ts draw-pointers.spec.ts draw-targets.spec.ts site-visit-handoff.spec.ts)
selected=(brief-speak-sketch.spec.ts draw-control-names.spec.ts draw-fit.spec.ts draw-pointers.spec.ts drawing-reopens.spec.ts site-visit-handoff.spec.ts)
found=$( (grep -lE "goto\\(['\"\`]/draw(['\"\`?#/])" "$root"/*.spec.ts || true) | xargs -rn1 basename | sort)
want=$(printf '%s\n' "${selected[@]}" | sort)
if [ "$found" != "$want" ]; then
  echo "Draw spec selection is out of date." >&2
  echo "Specs that open /draw:" >&2; printf '  %s\n' $found >&2
  echo "Specs selected in scripts/ci/draw-specs.sh:" >&2; printf '  %s\n' $want >&2
  echo "Update the list here and the paths in .github/workflows/draw-input.yml." >&2
  exit 1
fi
printf "$root/%s\n" "${selected[@]}"
