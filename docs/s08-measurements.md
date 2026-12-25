# Measurement boundaries — S08, roadmap #2 / Studio #5

The audit started from main `4cf5651`, including the merged #57. That change
already connected the architecture preference to Studio readouts. This
follow-up retains it and addresses the remaining metre-only inputs, workshop
and drawing labels, missing volume units and duplicated millimetre conversion.
S07 confirmed the input/readout scope does not overlap its #56 changes. Existing
Input styles and failure states are retained; the measurement input composes
the existing component.

## Canonical geometry and display

Positions, dimensions, focus distances and scene bounds remain **metres**.
Areas are square metres; volumes are cubic metres. The stored preference is
still `scene.settings['lens-arch'].units`, shared by all five disciplines.
The Studio header now exposes it without requiring an architecture lens.
Scene cards format their own scene's bounds, and switching scenes restores
that scene's preference rather than carrying another scene's units across.
Changing it submits only that setting, never a move, resize or conversion op.

`shared/units.ts` owns international inch/foot factors (0.0254 m / 0.3048 m),
formatting, parsing and scene preference resolution. The browser wrapper only
subscribes to the open scene's preference. Server drawing/build-sheet writers
read the same preference from the scene snapshot. No converter rewrites
source geometry or uses formatted text as its next numeric input.

Length readouts use the existing metre precision, with millimetres for small
metric dimensions to avoid displaying a nonzero length as zero. Imperial
overviews round to 1/8 inch; workshop labels use 1/64 inch. Fractions reduce
and carry across a twelve-inch boundary. Negative signs apply to the entire
quantity. Tiny nonzero inch values use decimal inches; large values avoid
unsafe integer fraction arithmetic. Area/volume show m²/m³ or ft²/ft³.

Editable fields retain decimal precision rather than feeding fractional
readout rounding back into the scene. An untouched field never commits on
blur, rerender, remount or a preference change. A deliberate edit is parsed
once to metres. Machine floating-point arithmetic still has its normal
finite precision; no arbitrary-precision geometry claim is made.

### What an editable field shows (#840)

A field shows a readable decimal. When the stored value is within half a
picometre (5e-13 m) of a whole nanometre, the field shows that nanometre
value: 2.9999999999999996 reads `3`. Otherwise it shows 15 significant
digits. A position or elevation within half a picometre of zero reads `0`; a
size never does. Rotation fields follow the same rule in degrees.

This is display only. Focus, Tab, blur, a unit switch, or typing the same
length another way (`3.00`, `300 cm`) writes nothing, so the stored value
keeps its residue until someone enters a different length. What they enter is
stored at full precision.

Sizes accept any length above zero, so very small geometry is allowed. Zero
and negative sizes are refused with "Length must be more than 0" and an
example in the display units. Other limits are stated with their unit.

## Whose setting display units are (#839)

Display units belong to the **scene**, not to a person or a single export.
Drawings and build sheets are labelled with them, so everyone who opens a
scene sees the same dimensions that its drawings carry.

- **Revision.** A change adds one scene revision and one history entry. It
  holds only the setting: sizes, positions and bounds stay the same.
- **History.** The entry names the previous and new units. If older history
  was trimmed, or a take was restored just before, the previous units are not
  known and only the new ones are named.
- **Undo.** Undo covers object edits only. Changing units, like any scene
  setting, clears the undo steps held in the browser. Switch the units back
  to reverse it.
- **Takes and files.** A saved take keeps the units it was saved with, and
  restoring it brings them back. Files already exported do not change, and
  exchange units never follow this setting (see below).
- **Two people at once.** A units change and another edit made from the same
  revision cannot both be saved by the server; the later one is refused.

Making this a personal preference would be a product decision: two people
could then read different dimensions from the same drawing discussion.

## Input grammar and validation

Dimensional fields accept decimal/scientific numbers, fractions, mixed numbers
and explicit `m`, `cm`, `mm`, `ft`/`feet`, `in`/`inches`, `'` and `"` units.
Examples: `-5' 6 1/2"`, `3/8 in`, `2½ inches`, `1 m 25 cm`, `1e-6 m`.
Unicode prime marks and minus signs are normalized. Bare numbers mean metres
in metric fields and feet in imperial fields, as stated in their labels/hints.
A single leading sign applies to the entire length. Signed terms inside a sum,
expressions, comma separators, zero denominators, malformed fractions,
non-finite results and unsupported unit suffixes are rejected.

Bounds are evaluated in canonical metres. Invalid edits show a field error,
set native form validity and emit no operation. Escape restores the source
value; Enter validates without submitting a surrounding form. Optional spatial
constraints can be cleared. Counts, degrees, ratios, exposure and optical
sensor/focal lengths are separate quantities, so they are not length-converted.
Camera optical millimetres remain explicit.

## Surface coverage

| Surface | Measurement behavior |
| --- | --- |
| Studio header, viewport, scale/readout legend and measurement tool | Shared display preference; grid geometry stays metre-based and its spacing is labelled in display units |
| Inspector / Blockout primitives | Signed dimensional input, dimensions/elevation and position readouts; rotation remains degrees |
| New scene / spatial constraints / breakdown sizes | Shared input; canonical metre requests; optional fields can be cleared |
| Film camera / shot list | Height and focus in display units; sensor, focal length, gate and aperture retain their optical conventions |
| Stage / World | Fixture focus, throw/pool, seat eye/target height, World offsets and clipping dimensions; counts/beam angles stay distinct |
| Architecture / interior | Room areas, dimensions, routes, clearance messages, sections, schedules and catalogue dimensions |
| Games | Metric length controls, kit dimensions and clearance messages; run speed remains explicitly m/s and angles remain degrees |
| Technical PDFs / build sheets | Display-unit labels, elevations, shot heights, dimension checks, cut-list preview, stock-sheet size and appropriately scaled metre/foot scale bars |
| Material / furniture schedules | Display dimensions/areas; raw source dimensions remain metre-valued; sub-millimetre CSV values are not erased as zero |
| Export preview | Display extents and bounding-box volume; clear statement of exchange units |

Metric workshop labels remain explicit millimetres for fabrication readability.
The source commercial stock-sheet designation is retained for old sheet
responses that do not yet include raw stock dimensions. New responses include
those metre dimensions so the human preview/PDF can convert them directly.

## Exchange format contracts

Display preferences do not alter machine geometry or declared exchange units:

- GLB, IFC and DXF geometry stays in metres; IFC area/volume remain m²/m³.
- USD geometry remains centimetres (`metersPerUnit = 0.01`); camera optics
  remain in their schema's optical units.
- MVR translations remain millimetres and its orientation basis unitless.
- STEP remains millimetres; raw workshop CSV columns explicitly declare mm.
- Schedule CSV columns explicitly declare metres. Its existing normal-size
  decimal presentation remains; very small nonzero dimensions retain digits.
- PDF drawing coordinates, paper millimetres and scale denominators remain
  unchanged by label formatting. Imperial scale bars use physically scaled
  feet rather than relabelling metre ticks.

## Regression evidence and reproduction

Unit tests cover signed/mixed/fractional input, malformed syntax, tiny and large
values, inch carry/reduction, dimension/area/volume separation, editable-value
round trips, 1,000 repeated translation/resize cycles and readout quantization
bounds. Component tests repeatedly switch
preferences, blur and rerender without calling the geometry commit callback.
Export tests compare machine outputs across preferences, preserve provenance,
check human drawing labels and verify unchanged template geometry.

The Chromium suite creates original fixtures in all five disciplines through
the actual API. It switches preferences repeatedly, checks header, Inspector,
viewport dimensions, measurement tool, discipline fields, build sheet/cut list,
export preview and persisted preference after reload. It compares every source
object and bound before/after and checks the operation log contains only the
preference setting. The stage case additionally edits a negative fractional
coordinate, rejects `1/0 in` without a revision change, and checks subsequent
switches do not round the new coordinate.

```sh
npm run check
npm test
npx playwright test units.spec.ts
```

This measurement work does not establish professional application-import
compatibility or resolve the separate provider-provenance acceptance gates.

Local evidence on the integrated branch: 540 Worker tests and 107 client tests
passed; a final focused 40-case unit run includes the added repeated-transform
regression. Type checks and the production build passed. The complete Chromium
suite passed 20 cases with two optional GLB cases skipped, including all five
measurement discipline flows and cross-scene preference restoration. A first
full browser attempt timed out on a queued engine export while another build
wrote the served assets. The isolated full run passed that same queue/download
case with one build owner; no queue assertion or timeout was changed.
