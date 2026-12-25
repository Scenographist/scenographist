# Second revision acceptance

The editable exhibition extends the existing museum plan. It has three rooms, four ordered visits and a stable second gallery visit. The intended client change is one width edit on the display aperture. The independent reference volume is outer 3.00 × 2.00 × 0.10 m less a centred through aperture 2.00 × 1.50 m for A and 2.20 × 1.50 m for B. The expected volumes are 0.300 and 0.270 m³.

The Chromium fixture uses local Wrangler, D1, R2, queues and the normal scene, take, review, and export APIs. It edits the aperture with the keyboard in Guided Studio, restores focus, switches to Advanced, undoes and redoes the edit, reloads, then plays the named return-visit light cue. The reviewer requests changes on B and later approves A through separate links. The editor proves that exactly one object's width changed and that A's take bytes, the route and the authored score stayed unchanged. Every package uses the same stored B. The test attaches its actual archives and a digest-only local receipt. The format checks and named software readbacks have distinct dispositions.

```sh
npm run test:e2e -- tests/e2e/second-revision.spec.ts
npm run test:worker -- worker/test/venue-operations.test.ts worker/test/second-revision-evidence.test.ts worker/test/q1-acceptance.test.ts worker/test/takes.test.ts worker/test/export-take-identity.test.ts
npm run check
```

Decode the named ZIP attachments from the JSON reporter into a clean directory. Use the pinned OpenUSD, IfcOpenShell, pymvr and pygdtf readers already used by the receiving lanes, then dispatch the exact visual and collision GLBs to the existing Godot readback. [Result and archive digests](receiving/2026-12-21-second-revision.json).

```sh
python scripts/receiving/read_second_revision.py engine-B.zip previs-B.zip stage-B.zip bim-B.zip
```

## The whole revision

`full-second-revision.spec.ts` makes all four of #150's edits by hand in Studio, then freezes B. Guided widens the aperture from 2.00 to 2.20 m and moves the speaker 1 m left, and the emitter anchored to it follows. Advanced moves the dwell stop ahead of the first gallery visit and retimes the held cue from 1 s to 2 s. That is frame 24 to 48 at 24 fps, and sample 48,000 to 96,000 at 48 kHz. The test checks that B differs from A in those four values only, and that A's stored take is unchanged.

| In package B | Game | Film | Stage | Architecture |
| --- | --- | --- | --- | --- |
| New stop order (`experience/plan.json`) | yes | yes | yes | yes |
| Moved speaker, read independently at x = 4 m | GLB JSON | OpenUSD | not carried; rig only | IfcOpenShell |
| Cue at its new time (`timing/cue-sheet.csv`) | yes | yes | yes | yes |
| Emitter at its new position (`timing/sound-sources.csv`) | yes | yes | yes | yes |
| Recordings | no | no | no | no |
| Export plan says the recordings are left out | yes | yes | yes | yes |

A receiver can set up the cue and the sound source again from `timing/`. They must do it by hand: the GLB, USD, MVR and IFC files do not play or hold either one. `timing/timing.json` holds the saved score and sound layout unchanged, and names what is not included. A package made before these files were added keeps its files and still says that it has neither (`shared/export/timed-omissions.ts`). So does an engine package requested through the API without a target. The emitter uses a synthetic stem reference; no audio was played or measured. [Digests and readbacks](receiving/2026-12-23-full-second-revision.json).

```sh
npm run test:e2e -- tests/e2e/full-second-revision.spec.ts
python scripts/receiving/read_second_revision.py engine-B.zip previs-B.zip stage-B.zip bim-B.zip --stops visit-arrival visit-dwell visit-gallery-first visit-gallery-return --cue-seconds 2
```

To measure the frame itself in all four packages, for A and then B:

```sh
python scripts/receiving/geometry/revision_check.py engine-A.zip previs-A.zip stage-A.zip bim-A.zip --aperture 2.0
python scripts/receiving/geometry/revision_check.py engine-B.zip previs-B.zip stage-B.zip bim-B.zip --aperture 2.2
```

To check both revisions at once, put the eight archives in one directory:

```sh
python scripts/receiving/geometry/pair_check.py DIRECTORY --self-test
```

`pair_check.py` holds the expected scene as numbers written by hand. It opens each file with a separate reader, turns it back into scene metres with the units and up axis that file declares, and compares.

| | A | B |
| --- | ---: | ---: |
| Aperture width | 2.00 m | 2.20 m |
| Frame volume, (3 × 2 − width × 1.5) × 0.1 | 0.300 m³ | 0.270 m³ |
| Cue | 1 s, frame 24, sample 48,000 | 2 s, frame 48, sample 96,000 |
| Speaker and sound source | x = 5 m | x = 4 m |

- **Compared:** the corners of every solid in GLB, OpenUSD, both DXF files and IFC; material IDs in GLB, OpenUSD, IFC and `materials.json`; the light, its aim and the camera in OpenUSD; the fixture and its focus in MVR; `timing/` in all four packages; and `package-info.json` against what the readers found.
- **Tolerances:** 0.01 mm on lengths, because GLB stores 32-bit numbers (0.0005 mm at 7 m); 1 cm³ on volumes; none on time.
- **Turn order:** only the sign can show a mistake here. It is turned 20°, 30° and 40° about X, Y and Z. Before it was added, moving and turning in the wrong order passed: the light lands on the same point either way.
- **`--self-test`** breaks revision B in 26 ways, one at a time, and needs the matching check to refuse each one.

On 25 December both revisions passed and all 26 faults were refused ([receipt](receiving/2026-12-25-revision-pair.json)). DXF carries no names or materials, so its solids are matched by shape and place alone. STEP is not in these packages; [native-step.md](native-step.md) covers it.

## Acceptance holds

- Game receives the revised width in the display aperture node. With writer profile 3 the frame is drawn with the aperture cut out. Its collision stays a closed box, because a window is not a way through. Gameplay traversal and Unity or Unreal acceptance remain open under the engine work and #148.
- OpenUSD reads the exact camera pose, focus and identity. Editorial timeline, connected audio and desktop NLE acceptance depend on the Film lanes and their receiver tests.
- The Stage archive uses flat MVR and one generic GDTF Dimmer. Software import evidence is scoped to fixture position and patch. The integrated light rehearsal has a visible cue label. The muted sound equivalent, nested and mounted comparisons, console and physical installation remain separate.
- On the 21 December baseline IFC4 had a 12-face solid proxy and no void relationship. With #894 it is an `IfcWall` with one `IfcRelVoidsElement`. On 25 December `revision_check.py` measured the frame of A and B in the GLB, OpenUSD, both DXF files and IFC: 0.300 and 0.270 m³, closed, in every one ([receipt](receiving/2026-12-25-opening-cuts.json)). No BIM, CAD, previs or stage application opened the files.
- Local bundle attribution and public remote availability are separate. The initial exact archives used a local build with unknown Worker release attribution. The public metadata probe did not yield a frontend/API pair. No hosted device, deployed release or venue is accepted.

## Evidence register and independent grading

The register matches every required shard against frontend, API, inputs, config, runtime, browser, receiver, evidence scope, oracle, authors, artifact admission and time window. An admitted retry can pass while retaining the first failed attempt. Unknown artifacts, omitted or skipped shards and stale releases remain held. The registry consumes admitted digests. Artifact transport, CI gates and promotion authority remain with the existing system.

A separate grader receives 24 submissions and an already committed reviewer-owned key, after submissions are frozen. Twelve distinct fault families each require one expected detection and one valid equivalent. The public synthetic test exercises the grading protocol with known answers. A reviewer still needs to prepare and run the real blind suite ([procedure](blind-journey-suite.md)). The 100 seeded completion orders exercise the scoped attachment logic for geometry, captions, emitters, renders and packages with wrong revision and wrong input controls. They test that contract in isolation. Re-run real orchestration and hosted performance under #487 with measured cold setup, queue delay, elapsed time, retained memory and billing before changing capacity.

## Pilot preregistration draft

The full protocol, allocation and consent text are in [pilot-study-procedure.md](pilot-study-procedure.md).

Assign 12 studios, with six starting in their usual workflow and six in Scenographist. Balance industry and assignment difficulty before seeing results. Each assignment uses an independently graded A and revised B, including one difficult suggestion with the same material effect in both arms. The grader records exact package digests, receiver builds, accepted hard violations and the reason for disposition. All starts, incomplete and withdrawn assignments remain in the ledger. Separate active editing, waiting, review, repair and support, and collect corrections, inaccessible steps and misunderstood suggestions. Use pseudonymous IDs and keep any identity or consent records outside the ledger.

Calculate the median paired active-time saving on pairs whose two independently reviewed packages qualify. Report complete, accepted and timed denominators separately, costs for all starts versus accepted results by industry, settled unrefunded purchases, distinct second projects within 60 days, purchase/return overlap and open follow-up windows. Proposed decision criteria are at least eight accepted timed pairs, median paired saving of at least 25%, zero accepted hard violations, four settled unrefunded purchases and three second projects. Unknown costs and missing observation windows remain unknown. Synthetic results always produce a hold. No population estimate follows from this cohort.

Recruitment, participant recording, payments and production access require separate owner approval after the prerequisite access, device, release and exact receiver evidence are available. No participant has been enrolled in this work.
