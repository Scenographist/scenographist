# Q1 shared acceptance fixture (#150)

`shared/acceptance/q1-fixture.ts` (`q1-three-room/1`) names the identities every Q1 receipt must use. It starts from `tests/fixtures/experience/museum.json`, as #150 requires, and keeps names already in use. Values are authored, not measured.

| Kind | Canonical ID | Source of the name |
| --- | --- | --- |
| Scene | `authored-museum` | museum.json |
| Zones | `zone-0`, `zone-1`, `zone-2` | museum.json |
| Route | `route-0`, visits `zone-0 → zone-1 → zone-2 → zone-1`, 2 m target width | museum.json ID; the ordered visits are a Q1 addition |
| Base objects | `graphic`, `screen`, `speaker`, `stand` | museum.json |
| Framed opening | `opening`: 3 × 2 × 0.10 m, aperture 2.00 (A) / 2.20 (B) × 1.5 m, frame volume 0.300 / 0.270 m³ | S07 take fixture (#418) |
| Exhibit instances | `exhibit-1`, `exhibit-2` of mesh `exhibit` | S07 take fixture |
| Cameras | `cam-1`, `cam-2` | S07 take fixture |
| Emitters | `emitter-speaker` (on `speaker`), `emitter-exhibit-2` (on `exhibit-2`) | Proposed here; S10 (#387) has not named Q1 emitters |
| Transition | light `key-light`, track `trk-key-fade`, cue `cue-hold-b`, shot `s12-transition`, frames 0–47 at 24/1 fps, 48 kHz audio | S07 `s12-transition` shot plan |
| Hold | `cue-hold-b` holds and releases at 1 s (frame 24, sample 48,000) in A and 2 s (frame 48, sample 96,000) in B | #150's cue arithmetic and 1 s shift; S09 trace (#436) |
| Fade | `trk-key-fade` rises linearly from 0 to 1 of the authored intensity over the 48 frames after the release | #150's 48-frame transition; the linear rise is S09's trace (#436) |
| Takes | `take-a` at revision 7, `take-b` at revision 8 | S07 take fixture |

Transition frames 0–47 count from the release, so they are project frames 24–71 in A and 48–95 in B. A receipt can state its timing in `FixtureClaim.timing`; `fixtureClaimProblems` then refuses a different hold, fade length or direction. A claim without `timing` is not checked for it.

The arithmetic checks are independent:
- 48 frames at 24 fps is 2 s. In #397's tick model the 48th frame boundary is `2 × TICKS_PER_SECOND`.
- B's 1 s cue shift is 24 frames and 48,000 samples.
- The frame volumes check both as exact decimals and in integer mm³.

## Reconciliation findings

These are recorded rather than changed, because each path has an owner.

- **S07 take B (#418)** moves the opening wall 0.5 m and keeps the 2.00 m aperture. #150's A/B proof widens the aperture to 2.20 m with the outer frame fixed. Until B widens the aperture, a B render cannot show the 0.300 → 0.270 m³ change.
- **S07 `s12-transition` (#418)** holds `cue-hold-b` at 0.5 s (frame 12) and fades `trk-key-fade` down from 60 to 15 cd over 1.5 s (36 frames). The shot length matches Q1, but the hold and fade do not match the timing pinned above. S07 needs to retime the shot before its render can stand as Q1 film evidence.
- **S09 playback fixture (#380, `tests/fixtures/playback/three-room.ts`)** uses `scene-three-room`, `room-a/b/c`, `route-visit` and 25 fps. **S10's sound fixtures (#387)** use `scene_sound` at 25 fps. Both are valid for their own suites. A Q1 receipt that cites them is refused by `fixtureClaimProblems`.
- **S12 #404's synthetic evidence test** uses placeholder IDs such as `obj-entry-frame` and `cam-arrival`. Those test the validator rules, not the fixture, and are listed in `RETIRED_FOR_Q1` so they cannot pass as fixture evidence.
