# Lighting modes and fixture identity in MVR/GDTF, and BlenderDMX 2.3.2 (#144/#148)

An operator's note. It covers:
- what the Stage lens writes for a fixture's mode, and what BlenderDMX 2.3.2
  does with it;
- how to spot a silent mode fallback;
- what happens to a fixture's identity when you rename, reorder or replace it.

Record: [`2026-12-10-gdtf-modes.json`](2026-12-10-gdtf-modes.json) (46 of 46
rows, 14 archives). Reproduce:
`bash scripts/receiving/run_gdtf_modes.sh <out>`. It needs `bpy==5.3.1` and
pygdtf from `scripts/mvr/requirements.txt`. BlenderDMX v2.3.2 is
commit-checked (`0928495a`) and installed under `<out>`. Only its MVR file
import runs; no DMX, Art-Net or network output is enabled.

## What Scenographist supports (the app)

**One channel layout per fixture type.** The **Mode** field in the Stage
inspector is a name only: you can type any name. The channels come from the
type, not the mode:

| Type | Default mode name | Channels, in order | Footprint |
| --- | --- | --- | --- |
| Profile, Fresnel, Wash | `1ch` | Dimmer | 1 |
| Moving head | `3ch` | Dimmer, Pan, Tilt | 3 |

- **Profile files.** The MVR carries one generic GDTF per type and beam angle,
  named `Scenographist@Generic_<Type>_<angle>deg.gdtf`.
- **Modes in a profile.** Each profile lists every mode name its fixtures use,
  sorted, and all of them have the layout above. So fixtures sharing a
  profile can carry different mode names, but **not** different channel
  orders or footprints.
- **Patch checks.** The Stage lens's patch warnings and the MVR writer use the
  same footprint.

Code: `modeChannels` and `gdtfDescription` in `shared/export/mvr.ts`;
`fixtureDefaults` in `client/src/components/lens/stage.tsx`.

## What was tested

Profiles and layouts as written, with BlenderDMX 2.3.2 on Blender 5.3.1
(`6dba84d904e6`):

| Archive (writer output) | Hierarchy | Profiles | Modes | Patch | Result |
| --- | --- | --- | --- | --- | --- |
| Five #144 rigs, app default modes (`<rig>-appdefault`) | nested (default) and flat | Nine: `Generic_Moving_Head` 18°, 26°, 36°; `Generic_Profile`, `Generic_Wash`, `Generic_Fresnel` at 26° and 36° | `1ch` (Dimmer), `3ch` (Dimmer, Pan, Tilt) | 1.1, 1.510 (3 ch to 512), 2.1 | 30 of 30 fixtures: same profile, mode, channels and patch |
| Same five rigs, `Generic 1ch`/`Generic 3ch` | nested and flat | as above | as above | as above | 15 of 15 identity rows per hierarchy ([9 December record](2026-12-09-blenderdmx.json)); not rerun |
| Concert rig, two modes per profile (`multimode`) | nested and flat | `Generic_Moving_Head_18deg` with `Generic 3ch` and `Show 3ch`; `Generic_Wash_36deg` with `Generic 1ch` and `Studio 1ch` | Same layout in both modes of each profile | 1.1, 1.510, 2.1, 2.512 | 8 of 8: each fixture keeps its own mode, including the second mode in each profile |

**What these show.** For the app's current contract, the receiver keeps:
- the declared mode;
- the type's channels, in order;
- the footprint;
- the patch.

This holds nested and flat. The nested or flat default is not decided here.

## What the receiver does beyond that (receiver behaviour, not app support)

Two **hand-edited** copies of the multimode archive, written by
`gdtf_modes.py probes`. The writer cannot produce either.

| Probe | In the file | BlenderDMX 2.3.2 shows |
| --- | --- | --- |
| Per-mode layout | `Show 3ch` = Pan, Tilt (2 channels) | `Show 3ch`, Pan, Tilt, 2 channels at 1.510. `Generic 3ch` stays Dimmer, Pan, Tilt |
| Unknown mode | Moving head 2 names `Absent 3ch` | **`Generic 3ch`** (the profile's first mode), 3 channels at 1.510. No warning |

**Per-mode layouts.** BlenderDMX would honour them if the app wrote them.
Whether the app should is an owner decision: it is a schema and writer
feature, not a fix.

## How to spot a silent fallback

BlenderDMX 2.3.2 substitutes without a warning in two cases:

| Cause | What BlenderDMX shows |
| --- | --- |
| A mode name the profile does not have (above) | The profile's **first** mode, in sorted order |
| A profile missing from the archive, or one it cannot read | Its own `BlenderDMX@RysyParLED@version7.gdtf` profile, and that profile's first mode |

Code: `fixture.py`, lines 680–695, and `mvr.py`, about lines 966–1075, in
2.3.2.

**Check, per fixture.** Compare what BlenderDMX shows with the fixture's
**Mode** and type in the Stage inspector:
- the **mode name** is the same;
- the **profile** is `Scenographist > Generic_<Type>`, not RysyParLED;
- the **channel count** is 1, or 3 for a moving head.

A different mode name, or a RysyParLED profile, means BlenderDMX substituted.
The patch alone will not show it: the address is kept.

**Where BlenderDMX shows these.** In 2.3.2's Fixtures panel, **Edit** with
advanced edit on shows:
- the profile, as manufacturer > name;
- the **DMX Mode** button, with the fixture's mode;
- the mode list, with each mode's channel count.

This is read from `panels/fixtures.py`. It was not observed in an interactive
session: the checks above read the same `profile`, `mode` and channel
properties headlessly (`scripts/receiving/blenderdmx_modes.py`).

## Fixture identity: rename, reorder, replace

Record: [`2026-12-10-mvr-identity.json`](2026-12-10-mvr-identity.json). It
comes from the same run, nested and flat, on the concert rig, with 18 of 18
checks passing.

**Writer.** A fixture's MVR UUID is derived from the scene and the object's
id, not its name or position. Renaming or reordering keeps the UUID. Deleting
a fixture and adding a new one gives a new UUID, even when the name, mode,
patch and pose are the same.

| Change in Scenographist | MVR (writer) | BlenderDMX, fresh import | BlenderDMX, re-import into the same show |
| --- | --- | --- | --- |
| Rename a fixture | Same UUID, new name | Same UUID, fixture id, mode and patch; user fixture name updated | Updated in place, matched by UUID |
| Reverse the object order; move a fixture from one group to another | Same UUIDs | Same UUIDs, names, ids and patch | Updated in place |
| Delete a fixture and add it again | New UUID; same name, id, mode, patch | The new UUID, with the same name, id and patch | **The old fixture stays and the new one is added: two fixtures share 1.510** |

**For operators:**
- **Identify fixtures by UUID, fixture id or user fixture name.** BlenderDMX's
  object names (`Generic_Moving_Head 0001`, `0002`, …) are numbered in import
  order. After the reorder above, the two moving heads swapped numbers.
- **After replacing a fixture, don't re-import into the existing show.**
  Import into a new show, or delete the old fixture in BlenderDMX first.
  Otherwise the show keeps both, on the same address.

The writer is not at fault in the replacement case: the new object is a new
fixture. Whether Scenographist should carry a replaced fixture's identity
over is an owner decision.

## Nested and flat geometry (existing record, not rerun)

From the [9 December record](2026-12-09-blenderdmx.json) and
`docs/receiving-tools.md`, all 15 fixtures, each form:

| | Nested | Flat |
| --- | --- | --- |
| Identity, name, fixture id, profile, mode, patch | ok | ok |
| Position, focus target, beam aim | mismatch | ok |
| Mounting orientation | mismatch | 4 of 15 ok; the other 11 are replaced by BlenderDMX's Track To, by design |

The nested mismatches come from the receiver: it does not compose nested
group transforms, and it looks up focus points only in the fixture's own
ChildList (`mvr.py` in 2.3.2). The writer's world transforms pass the parser
check (`scripts/mvr/verify.py`).

This note does not choose between nested and flat.

## Evidence kinds

| Kind | Source |
| --- | --- |
| Writer | `rigMvr` output from `gdtf-modes-fixture.ts` |
| Archive (parser evidence) | the MVR XML, and each GDTF's `DMXMode`, read with ElementTree |
| Parser (parser evidence) | pygdtf 1.4.5 |
| Receiver | BlenderDMX 2.3.2 after its own MVR import, and after a second import into the same show |

The probes are receiver evidence only.

## Owner decisions (10 December)

1. **Contract: keep one layout per type, and state it.** This note states
   it (see "What Scenographist supports" above). The MVR plan warning is unchanged: it is
   written into every `rig.mvr` as a `<Warning>`, so new wording would change
   the export bytes of every existing scene and break the byte-identical
   golden in `worker/test/experience-presets.test.ts`. Changing the in-archive
   wording needs its own decision, with that golden's owner. Per-mode channel
   layouts are not planned.
2. **Replaced fixtures: document only.** A replacement stays a new fixture
   with a new UUID. The operator advice above avoids the doubled patch.
3. **Nested or flat: nested stays the default,** and BlenderDMX gets a
   report about nested GroupObject transforms and FocusPoint lookup. The
   draft is [`blenderdmx-report-draft.md`](blenderdmx-report-draft.md), for
   the owner to file upstream.

4. **Receiver support labels: BlenderDMX 2.3.2 is tested, nested and flat;
   every other MVR receiver is untested.** The labels are below.

## Receiver support labels

A label says what has been run, not what a receiver might do. "Tested" covers
only the rows named, on the receiver build named, from local file import.

| Receiver | Label | What the label covers | What it does not cover |
| --- | --- | --- | --- |
| BlenderDMX 2.3.2 (commit `0928495a`) in Blender 5.3.1 `bpy` `6dba84d904e6` | **Tested, nested and flat** | Fixture identity (UUID, name, fixture id), profile, mode, channel order, footprint and patch: 15 of 15 per hierarchy ([9 December](2026-12-09-blenderdmx.json)) and 46 of 46 ([10 December](2026-12-10-gdtf-modes.json)). That includes **several modes in one profile** (8 of 8), rename, reorder and a second import into the same show. Position, focus target and beam aim match **flat** | **Nested:** position, focus target, beam aim and mounting orientation do not match. The receiver does not compose nested group transforms (the report is [`blenderdmx-report-draft.md`](blenderdmx-report-draft.md)). **Flat:** mounting orientation matches 4 of 15; BlenderDMX replaces the rest with Track To, by design. An unknown mode falls back to the profile's first mode with no warning (see "How to spot a silent fallback"). No DMX, Art-Net or network output was run |
| Vectorworks Spotlight, grandMA3, Capture, Depence, Lightwright, WYSIWYG and any other MVR receiver | **Untested** | Nothing beyond the parser checks (`scripts/mvr/verify.py`, pymvr, pygdtf), which are file evidence, not receiver evidence | Everything: none of these applications is available here ([`docs/receiving-tools.md`](../receiving-tools.md#tools-not-yet-recorded), "Tools not yet recorded") |

A new receiver run adds a row here with its own dated record; it does not
change an existing label.
