# AV inspector (#135)

This integrates the existing evidence/calculation core from PR #179 and saved
Experience/Exhibition preset contract from PR #185. It does not replace either
foundation or implement #136's journey rail or #140's installer/readiness UI.
The review PR is stacked on `codex/s03-135-av-integration-base`, a merge of those
exact existing heads over current main. Owner integration must merge #179 and
#185 first, then retarget/rebase this unique diff to main and rerun checks.
Do not merge the integration-base branch to bypass review/protection rules.

## Authoring and selection

Opt into an existing Experience/Exhibition preset in Blockout. Open **AV
inspector · evidence and geometry**, or use **AV: open evidence inspector** in
the existing command palette. The existing accessible dialog pattern avoids
clipping the inspector behind Studio's dock on phones. Closing and reopening
retains an unsaved setup; changing scenes resets it. Choose the screen, projector lens reference point
and viewer-eye object. **Use selection as…** binds the ordinary Studio Plan or
outliner selection. The linked X/Z plan and X/Y elevation are orthographic
projections with equal pixels/metre on both axes; their focusable markers select
the same objects by pointer, Enter or Space. Selection is also stated in text,
not just colour. Coincident projections can overlap: the named keyboard controls
and object selectors remain available. These are AV reference diagrams, not a
new 3D elevation camera, sightline/occlusion analysis or equipment catalogue.

Scene object positions are already world-space box centres. Screen dimensions
use the assigned local width/height; placement uses the existing XYZ-degree
rotation convention and local +Z front. Viewer eye uses the selected object's
position with **no inferred eye-height offset**. Explicitly place that reference
point, rather than assuming a person's mesh centre is an eye measurement.

Every input shows **measured**, **assumed** or **missing**, its canonical unit,
source and reference. Object bindings initially mean assumed/drawing. The lens
ratio and ceiling are missing until supplied, and user-entered numbers initially
mean assumed/estimate. An authored object is not automatically a site survey.
Measured is a caller assertion with a reference, not independent verification.

A generated/visual-only source or ancestor always resolves to assumed/generated.
Changing a bound dimension or pose invalidates a prior measured value for that
input; it becomes assumed/drawing with a changed-geometry reference. Rebind the
source against its current geometry before asserting a fresh measurement.
Deleted/unbound objects resolve to missing; stale zone/route associations become
unresolved questions. No geometry, asset, material or object provenance is edited.

Save uses the ordinary revision-checked scene operation. An unavailable/refused
write retains unsaved state and the existing Studio error path. Reload and take
restore reuse existing scene persistence. Optimistic snapshots are shown as a
pending write until acknowledged; refusal preserves the canonical draft and
reason for explicit retry, rather than adopting a rollback as the new draft.
No D1 migration or automatic setting
is added to existing scenes. This adds no separate generic undo system; existing
operation history and snapshot/take mechanisms remain authoritative.

## Saved and consumer contract — S08 #136 / #140

`shared/lens/experience/av-scene.ts` exports:

- `AV_KEY = 'lens-av'`, `SavedAv` / `savedAvSchema`, `emptyAv()`, `avOf(scene)`.
- `avOp(value|null)` produces the existing `set scene setting` operation.
- `bindAvObject(setup, scene, 'screen'|'lens'|'viewer', id|null)` supplies explicit
  assumed bindings; `resolveAvInput(setup, scene)` resolves **current** geometry.
- `avEvidenceHandoff(scene, setup?)` returns null for an absent setting, otherwise
  a versioned report with scene ID/revision, bindings, seven input rows, results,
  unresolved questions and limitations. `source` is saved or preview, based on
  whether the validated setup matches the saved scene setting. Installer callers
  should omit the setup argument and use a frozen scene/take snapshot; a draft
  preview must not be represented as persisted evidence. Use this resolver rather
  than presenting stale values directly from the saved input snapshot.

```ts
// Optional setting; no defaults are inserted into scenes lacking it.
{
  version: 1, units: 'm',
  screenObjectId: string|null, lensObjectId: string|null,
  viewerObjectId: string|null, zoneId: string|null, routeId: string|null,
  input: AvInspectorInput
}
```

Input evidence is `{state:'missing'}` or
`{state:'measured'|'assumed', value, source, reference}`. Sources are survey,
manufacturer, drawing, estimate or generated. Present references are nonempty.
Generated values and estimates cannot be measured; editing a measured numeric
input resets it to an assumption pending fresh evidence. Handoff input rows contain
`{id,label,value,unit,state,source,reference}`; a missing value/source/reference is
null. The core's input rows now carry their value, so installer consumers do not
need to reconstruct it from labels or parse formatted strings.

Result rows contain `{id,label,value,unit,evidence,inputs,missing,notice?}`.
Evidence is measured only when **all** inputs are measured, assumed if any is
assumed, or blocked with a **null** value and named missing inputs. A null result
with present inputs can mean indeterminate/off-axis/coplanar geometry; retain
its notice and do not turn it into zero or a positive fit claim. Unresolved
questions carry `{input,question,blocks}`; `zoneId`/`routeId` questions carry no
numeric result dependency. Preserve the opaque IDs and existing ordered stop
contract from #133; this inspector never reorders the route.

`report.units = {length:'m',angle:'degrees'}`. Ratios are dimensionless;
placement labels state metres/degrees. Canonical evidence, SVG axes and saved
numbers stay metres/degrees. Result lengths reuse the existing shared display
formatter, including millimetres for small metric quantities and the established
feet/inches preference. Display conversion never rewrites AV evidence or geometry.
Preserve scene revision/source take in #140's package context; this helper reports
the revision of the scene/snapshot supplied, not a fabricated take ID or timestamp.
There is no new wattage, circuit sizing, brightness or provider cost estimate.

### Evidence follows the object it was recorded against (S04)

`savedAvSchema` has an optional `evidenceObjectIds: {screen, lens, viewer}`.
`bindAvObject` and `emptyAv` fill it in. `resolveAvInput` honours a measured
screen, lens or viewer claim, and any lens throw ratio, only while
`evidenceObjectIds[role]` names the object bound now. Otherwise the geometric
input becomes `assumed`/`drawing` with the reference "Bound object is not the
one measured: …", and `lensThrowRatio` becomes `missing`, which blocks throw.

This closes a reproduced gap. A raw `set scene setting` write (REST ops, MCP or
another client) could rebind the lens to a device with no optical data and keep
the old measured ratio, so throw read as measured 6 m. It could also move a
screen survey to a different screen of the same size. If the record is absent,
the binding is unknown, so those claims are not trusted. The setting is still
stored exactly as written. Assumed and missing inputs, ceiling height, zone and
route are unchanged, and no D1 migration is needed.

`bindAvObject` also clears a lens ratio unless the existing record already
names that lens. Otherwise, re-binding the same lens would turn an unrecorded
ratio from an earlier payload into a verified one. If an earlier payload has no
record, its claims stay unverified until someone enters them again; no
historical measurement is inferred. Removing a bound object makes its inputs
`missing`. Re-adding the same object (undo) with unchanged geometry restores the
recorded claim, while different geometry downgrades it. Take restore returns the
exact saved payload. `worker/test/av-evidence-identity.test.ts` checks the
labels and whether `lensWithinThrowRange` can claim a measured fit at each step,
reading back from D1 every time.

## Compare two projection setups

Open **Compare projection setups** to see both throw ranges and the evidence
state for each. **Edit primary setup** and **Edit comparison setup** select
which setup the object pickers, plan and elevation, and evidence controls edit.
The cards identify previews and saved setups. Saving or discarding applies to
the setup being edited. Switching between them keeps both drafts.

Each setup records its own screen, lens and viewer. Replacing a lens clears
the ratio for that setup and names the missing ratio in its throw range.
The other setup still uses its own saved basis. The synthetic comparison
uses 4 m × 1.2–1.5 = 4.8–6 m and 3 m × 0.8–1.0 = 2.4–3 m.

The optional `lens-av-comparison` scene setting uses the same schema as
`lens-av`. A saved take captures both. The Power/AV schedule reads them from
the export snapshot and matches each relevant device by ID. If both setups
bind the same device, its row asks which setup applies and leaves the range
blank. These ranges are calculations from recorded inputs. Site approval
requires separate field evidence.

## Hand calculations and checks

The fixtures are authored synthetic numbers, not actual venue surveys,
manufacturer compatibility findings or provider output. For a 4 × 2.25 m screen
centred at (0,2,0), lens at (0,2,7), viewer eye at (0,1.2,6), ratio 1.5–2.0 and
an assumed ceiling of 3.2 m:

| Result | Independent calculation | Expected |
| --- | --- | --- |
| Throw range | 4 × [1.5,2.0] | 6–8 m |
| Lens to screen plane | absolute Z difference | 7 m |
| Viewer to centre | √(6² + 0.8²) | 6.053098 m |
| Off-axis angle | atan(0.8/6) | 7.594643° |
| Horizontal projected span | 2 atan(2/6) | 36.869898° |
| Vertical projected span | atan(1.925/6) + atan(0.325/6) | 20.888464° |
| Ceiling above screen | 3.2 − 2 − 2.25/2 | 0.075 m, assumed |

Missing lens ratio blocks both throw distances and names `lensThrowRatio`; no
default ratio is inferred. Selecting a different lens clears the previous
device's optical evidence; a deleted/unbound lens blocks throw even if a stale
ratio remains in the input snapshot. The fixture includes a second lens without
optical data, and switching back still requires re-entering the specification.
A rolled 90° screen instead has its **width** vertical:
top = 2 + 4/2 = 4 m, clearance = **−0.8 m**. The prior core returned +0.075 m
for this case; the regression failed before the fix. Clearance now uses the
highest corner from existing `surfaceGeometry`, including pitch/roll, with width
included in its evidence dependencies.

```sh
npm run test:worker -- worker/test/av-inspector.test.ts worker/test/av-inspector-integration.test.ts worker/test/av-scene.test.ts worker/test/experience-presets.test.ts
npm run test:client -- client/src/components/experience/av-inspector.test.tsx
npm run test:e2e -- tests/e2e/av-inspector.spec.ts tests/e2e/experience-presets.spec.ts
node --import tsx script/evaluate-av-inspector.ts > /tmp/av-inspector.json
python3 scripts/check-av-inspector.py /tmp/av-inspector.json --self-test
```

The independent stdlib Python reader checks five cases within 0.5 mm /0.005°:
known, missing lens, generated source, rolled screen and changed geometry. Five
negative controls corrupt distances, invent a missing-lens zero, forge measured
generated evidence, change units and restore the incorrect rolled clearance.
Five more refuse a repeated case, a repeated result row (a later valid copy can
no longer hide a corrupted one), a missing case, and a missing result row,
checked or not. Each control must fail with its exact case, row and reason.

Since #495 the checker makes a second comparison after the authored oracles.
For every case it derives all eleven answers again from that case's seven input
rows (throw range = screen width × throw ratios, lens and viewer positions in the
screen's own axes, ceiling clearances) with its own stdlib code, and compares
value, evidence label, the input ids each result depends on and the blocked /
missing lists. A repeated input id is refused, a result with a missing required
input must be blocked, and measured is accepted only when every input it depends
on is measured. Eight more controls cover these (18 in total), and
`python3 -I scripts/test_experience_checkers.py <results-dir>` alters the passing
report 116 ways (55 values, 55 evidence labels, 5 duplicated inputs, 1 missing
lens labelled measured) and requires each to fail with its named reason. The
command line before #495 accepted 34, 48, 5 and 1 of those. Example: a 5 m
screen with ratios 1.5 to 2 needs 7.5 to 10 m, so "in range" at 7 m now fails.
Each result and input row must also carry the label and unit of a fixed table in
the checker (metres reported as "ft", or the shortest throw labelled longest,
fails), a measured input needs a survey, manufacturer or drawing source and a
reference, and a third comparison (`check_inputs`) holds the seven input rows of
each case to the authored fixture, written out again in the checker. That last
one refuses an input edited together with the results that follow from it,
which the derivation alone accepts: of 34 such copies the authored oracles
accepted 17. Six more controls cover these (24 in total). The same test script
counts these further classes separately (`extraMutations` / `extraRejected`):
110 result units and labels, 70 input units and labels, 84 inputs without a
usable source or reference, 5 ceilings relabelled measured with their results,
34 inputs edited with their results and 55 changed dependency lists. Every
`rejected` figure is counted copy by copy from what the checker did, and the
summary fails if a count falls short even when the status says passed.
The checker pins the five authored cases; it does not prove a measurement was
taken, and a new case needs its inputs added to the table.

The checker prints one JSON line. On failure it names the case and row with a
fixed reason, never a value, and exits 2; an unreadable report exits 3, and an
accepted negative control exits 4. CI runs it alongside the independent
experience geometry readback, even when a geometry stage fails, and writes a
public step summary from allowlisted fields only
(`scripts/experience-geometry-summary.py`).
API tests use actual local scene writes/reload/takes, stale/foreign refusals and
Worker-derived generated provenance from explicitly recorded job metadata.
Chromium uses synthetic scene objects and actual local D1 operations, Plan
picking, linked keyboard selection, missing inputs, save/reopen, unit preference
conversion and desktop/phone axe checks. No paid or production calls are made.

Rollback the UI while retaining the additive nullable `lens-av` registration to
read/edit existing scenes containing it; older builds without that registration
cannot validate the new setting. No existing document is rewritten on startup.
