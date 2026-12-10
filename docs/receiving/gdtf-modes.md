# GDTF modes: current contract and receiver compatibility (#144/#148)

Record: [`2026-12-10-gdtf-modes.json`](2026-12-10-gdtf-modes.json). Reproduce:
`bash scripts/receiving/run_gdtf_modes.sh <out>`. It needs `bpy==5.3.1` and
pygdtf from `scripts/mvr/requirements.txt`; BlenderDMX v2.3.2 is
commit-checked and installed under `<out>`.

## The writer's contract today

- **A fixture's mode is a label.** The Stage inspector's **Mode** field is free
  text (`client/src/components/lens/stage.tsx`). The defaults are `1ch`, and
  `3ch` for a moving head.
- **Its channels come from the fixture type, never from the mode.**
  `modeChannels(type)` in `shared/export/mvr.ts` gives Dimmer for profile,
  fresnel and wash, and Dimmer, Pan, Tilt for a moving head. The address
  checks use the same count: `patchProblems`, and `rigMvr`'s validation.
- **One GDTF file is written per type and beam angle.** It lists every mode
  name that the rig's fixtures of that type and angle use, sorted. Every one of
  those modes has the same channels.

So two fixtures sharing a profile can name different modes, but those modes
cannot differ in channel order or footprint.

## Compatibility matrix

Columns:
- **Writer:** whether the writer can produce the case.
- **Archive:** what the MVR and its GDTF say.
- **Parser:** pygdtf 1.4.5.
- **Receiver:** BlenderDMX 2.3.2 on Blender 5.3.1, a local MVR file import.

| Case | Writer | Archive | Parser | Receiver | Status |
| --- | --- | --- | --- | --- | --- |
| One mode per profile (the five #144 rigs) | Yes | Mode and channels per fixture | Same | Same profile, mode, channels and patch: the [9 December record](2026-12-09-blenderdmx.json), 15/15 rows, nested and flat. 9 fixtures' channels checked on 9 December (#144 comment) | Round-trips |
| Two mode names in one profile, same channels | Yes: two fixtures of one type and angle with different **Mode** text | Both `DMXMode`s; each fixture names its own | Same | Each fixture keeps its own mode, including the second (non-first) one: `Show 3ch` at 1.510 (3 channels) and `Studio 1ch` at 2.512 (1 channel) | Round-trips today. Not a support label |
| Two modes in one profile with different order or footprint | **No.** Channels come from the type | Hand-edited probe only: `Show 3ch` = Pan, Tilt | Pan, Tilt | Loads Pan, Tilt, a 2-channel footprint at 1.510, while `Generic 3ch` stays Dimmer, Pan, Tilt (3) | Writer cannot produce it. The receiver would honour it |
| Fixture names a mode its profile lacks | No: the profile is built from the fixtures' own modes | Hand-edited probe: `Absent 3ch` | Mode not found | **Silently substitutes the profile's first mode** (`Generic 3ch`), with the same patch | Only the mode name shows it. The record's DMX mode row would flag it |

The probes in rows 3 and 4 are **hand-edited copies** of the writer's archive
(`gdtf_modes.py probes`). They are receiver evidence only, not writer output.

## Owner decisions this leaves

1. **Keep the single-layout contract** (the mode is a label; the channels
   follow the type) and state it where the export and the receiver support
   labels are described. **Or** make per-mode channel layouts a writer
   feature: that changes the fixture schema, the GDTF writer and the patch
   checks. That is a feature, not a fix: no writer defect was found.
2. **Whether "several modes in one profile" becomes a receiver support
   label.** Row 2 round-trips today.

The nested or flat default and the receiver labels stay with the owner.
