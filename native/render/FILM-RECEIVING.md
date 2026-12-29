# Shot delivery and film receiving evidence (#392 H2)

Owner: Session 07. Receiver records are coordinated through #148.

**Everything below is a CPU fixture result checked with a local decoder.**
No owned GPU, named film workflow or live service was used. Checks run
with:

```bash
node --import tsx --test native/render/*.test.ts
```

## The shot
- **Recipe:** `scenographist.native-shot/v1` (`shot.ts`). The plan digest is the SHA-256 of the canonical plan.
- **Pinned in the plan:**
  - take ID and digest, and scene revision;
  - camera ID and revision (lens: the camera's frozen vertical FOV, pinhole);
  - rate 24/1, frames 0–23 inclusive;
  - shutter 180°, 2 samples;
  - light revisions;
  - colour configuration digest, display `sRGB`, view `Standard`;
  - render size, samples and seed;
  - renderer name, version and engine digest;
  - the recorded trace.
- **Boundary semantics:** frame *i* covers output time [*i*/24, (*i*+1)/24). The shutter opens at the frame start. Samples sit at the midpoints of equal parts of the open interval. A 360° shutter never samples the next frame.
- **Timebase:** T1's tick model (705,600,000 ticks/s) from `shared/playback/ticks` (#397, merged), re-exported by `timebase.ts`. The shot tests pin the values the recipe relies on.
- **Holds:** a manual cue at project tick H holds project time until the recorded Go (`wallMs` → ticks), then resumes from H.
- **Tracks:** sampled linearly by a local stand-in for #397's `sampleTracks`.
- **H2 fixture:** exhibit 2 moves at 4.8 m/s and crosses the centre marker at project time 0.5 s = frame 12. The take also has an unlit patch chart and an HDR beacon (scene-linear 4, 2, 1).
- **S12 transition:** 48 frames at 24 fps. The key light fades 60 → 15 cd over 1.5 s. The hold at 0.5 s is released by a Go recorded at 1.0 s, so frames 12–24 hold (13 frames, 13/24 s).

## Delivery
- **Master per frame:** `<shot>.<index:05>.exr`, uncompressed scanline half-float B/G/R, scene-linear Rec.709, data window = display window. The header carries frame, plan, take, renderer and colour strings.
- **Frame identity:** `<shot>.f<index:05>`.
- **Journal:** `journal.jsonl` lists accepted frames (index, bytes, SHA-256, plan, renderer). A frame without a matching journal entry is rendered again. A journal written by another renderer build or plan is refused, never mixed.
- **`sequence.json`:** the ordered frames, each with output tick, project ticks, time as a rational, bytes and SHA-256, plus take, plan, camera, rate, count, duration and the review file.
- **Review:** `<shot>.review.mp4`. The masters are view-transformed once, then encoded by the local ffmpeg/libx264 as H.264 yuv420p, CRF 10, BT.709 matrix and primaries, sRGB transfer, limited range. **No audio stream.**
- **Frame jobs:** `render.frame@1` runs on the #388 agent. Frame jobs and retries are separate from the parent shot, which assembles, publishes once (`LocalShotPublications`, a local S05 adapter) and settles once (`MockSettlement`, a local S06 F7 mock, keyed by idempotency key and quote).

## Display proof (#568)
`proof.ts` records how the masters look through one display transform: the digest of each master, the digest of the transform, and the digest of each 8-bit frame shown. The transform is sRGB / Standard at an exposure from -10 to 10 stops. It is applied to the masters in memory, so highlights above 1 can be looked at without a new render.

- The record is separate from the take, the plan and the sequence manifest. **Another transform makes the proof out of date and nothing else:** no frame is rendered again and no other digest changes.
- A changed, missing or added master, another take or an altered record is named.
- It is a software result. It is not evidence of a calibrated screen or of measured light.
- **Compared with OpenColorIO.** `scripts/receiving/check_display_proof.py` reads the masters with OpenEXR and shows them through a published OCIO configuration, at 0, -2 and +3 stops. A rendered frame gives the same codes. A frame that holds every finite 16-bit float value differs in at most 9 of 196,608 codes, each by one step. Those values lie within 0.001 of a code step from a rounding boundary. The result, with the configuration's digest, is in `docs/receiving/2026-12-29-display-proof.json`. The renderer itself does not load an OCIO configuration.

```bash
node --import tsx scripts/receiving/display-proof-fixture.ts /tmp/display-proof
python -I scripts/receiving/check_display_proof.py /tmp/display-proof --self-test
```

The check needs `opencolorio==2.6.0`, `openexr==3.5.5` and `numpy`, and is not part of CI.

- The colour configuration pinned in the take covers the working space as well as the display, so a take that pins another one is still refused as a whole.

## Receiver used here
| Receiver | Version | Role |
| --- | --- | --- |
| ffmpeg / ffprobe | 6.1.1-3ubuntu5 (container) | decoder-level receiver: it reopens the EXR sequence and the review file. It is **not** a film workflow. |

No named film workflow (Blender, DaVinci Resolve, Nuke) is installed. The
OpenEXR library was not available to check the masters, so they were checked
by this repository's reader and by ffmpeg's EXR decoder.

## Results (fixture)
| # | Check | Result |
| --- | --- | --- |
| 91 | Masters, sequence manifest and review map to take A's digest and the plan digest | pass |
| 92 | Receiver and version recorded | ffmpeg 6.1.1 |
| 93 | ffprobe reads 24 EXR frames at 320×180; the beacon reads 4.0 in ffmpeg's float decode; data and display windows both [0,0,319,179] | pass |
| 94 | First and last frames vs reference display renders: mean absolute difference < 2.5 code values | pass |
| 95 | Midpoint frame: all 10 instances present, colour at each interior landmark within ±12; mover on marker within 3 px | pass |
| 96 | Patch centres: master within 0.003 linear, review within ±8 codes; beacon ≥ 245 (clipped once); grey 128 round trip exact | pass |
| 97 | pts step 1/24 s; 24 frames, 1.000 s; S12 transition 48 frames, 2.000 s, 13-frame hold, changes either side | pass |
| 98 | Empty mesh refused by the recipe, naming the asset | pass |

## Losses and limits (for #148)
- **Review encode:** H.264 4:2:0 softens colour at edges. Tolerances are measured at patch centres and interior landmarks only.
- **EXR features:** uncompressed only; no alpha, no compression variants, no overscan (data window ≠ display window) case.
- **Colour:** the renderer loads no OCIO configuration file; the pinned configuration is this repository's sRGB/Standard definition. No ACES.
- **Motion blur:** a box filter over 2 shutter samples. Not a production motion-blur model.
- **Lens:** pinhole only. No depth of field or distortion.
- **Sound:** none, by design (silent output).
- **Not verified at all:**
  - a named film receiver (import, conform, timeline cadence, colour management);
  - an owned-GPU render;
  - real A1, T1, F2 or F7 services;
  - a real interrupted node.

## For Session 08 (USD material and empty-asset issue)
This recipe produces no USD and reads no USD. Isolation:
- **Empty meshes:** refused before rendering (`TakeError missing`, naming the mesh). An empty asset can therefore not reach a frame silently. If one shows up in a USD export, it comes from the export, not this renderer.
- **Materials:** bound by ID and version from the frozen take, with textures checked by digest. A missing binding is refused. Any material loss seen in a USD receiver is an export-side difference.
- **Hand-off to S08:** the fixture take (`testing/fixture.ts`) and its digest, for comparing a USD export of the same take.

## Still owed (H2 acceptance)
1. On an owned GPU: render frames 0–23, interrupt frame 12, requeue it alone, confirm the 23 other hashes, and record driver/runtime, wall time and peak VRAM.
2. A duplicate completion and settlement reply on the real F2/F7 services: one publication, one logical charge under the quote.
3. Import into a named, versioned film receiver: 24 frames, one-second duration, cue at frame 12, framing and colour transform within these tolerances. Record receiver settings, outcome and losses under #148.
4. Replace the A1 adapter with S05's manifest and the settlement mock with S06's F7. (The T1 port was replaced by `shared/playback/ticks` once #397 merged.)
