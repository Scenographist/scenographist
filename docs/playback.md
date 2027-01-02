# Experience score and playback (T1, #380)

Owner: Session 09. Code: `shared/playback/`. Tests: `worker/test/playback-*.test.ts` with the synthetic three-room fixture in `tests/fixtures/playback/three-room.ts`. Fixture results are not acceptance.

## Data
- **Score v1** (`score.ts`) lives in a scene or take snapshot at `settings["playback-score"]`. It is read only, never rewritten.
  - A missing score is read as a virtual empty score (`status: "legacy"`).
  - Any other version is refused (`status: "unsupported"`) and the stored value is left as is.
- **Tracks** target `{ kind, id }`. The kind is `object`, `zone`, `stop`, `light`, `camera` or `media`, and targets are matched by stable ID. Labels are display only.
- **Track parameters:** `intensity`, `gain`, `level`, and for scene objects `visible` (in sight from 0.5 up), `move-x`, `move-y`, `move-z` (metres) and `turn` (degrees about the vertical, left is positive). Moves and turns are added to where the scene puts the object. An older build refuses a score that uses the last five and leaves it as stored.
- **Cues** use stable IDs. Each has a trigger:
  - `time` at a tick;
  - `manual`, which holds at a tick until Go;
  - `zone-entry` with `after` and `rearm: once | every-entry`.
- **Changes** are envelopes of control points (`at` ticks after the cue fires) with a `linear` or `step` curve.
  - A linear change ramps from the value at the cue's own fire tick.
  - A point at `at: 0` is a zero-duration change.
- **The take is read through a port** (`PlaybackManifest` in `targets.ts`): take ID, content digest, target IDs by kind, pinned asset digests and zone outlines.
  - Until S05's immutable take manifest (#374) lands, `manifestFromSnapshot` is a local double over today's take snapshot (`source: "double"`). The port is what T1 needs from #374; it is not a second take protocol.
- **Dangling targets** are reported by `resolveTargets` before playback. Replay refuses them.

Scene operations accept both score versions under `playback-score`. The native frozen-take API verifies the sealed score on read and supplies a virtual empty 48 kHz score for old manifests. Studio's rehearsal editor reads v1. If another writer saves v2 during a rehearsal edit, Studio keeps the local draft for recovery. [Native frozen-world endpoints](native-frozen-world.md)

## Time
- **Ticks:** project time is an integer number of ticks, 705,600,000 per second (`ticks.ts`). Every frame of 24, 25, 30, 48, 50, 60, 90 and 120 fps, and of the 1001-denominator rates, falls on a whole tick.
- **Decision (owner, 29 December 2026):** Studio keeps this rate for saved scores, although #380 asks for 48,000 ticks per second. Saved scores and frozen takes stay as they are. At 48,000, a frame at 30,000/1,001 fps is 1,601.6 ticks, so it would have to be rounded. Scores of version 2, at 48,000, are still read, and one second is still 48,000 audio samples.
- **Frame rates** are positive rationals `num/den`.
- **Frame/tick conversion** uses BigInt arithmetic with explicit rounding (`floor`, `ceil` or `nearest`). Rounding matters only for rates that don't divide a tick.
- **Venue time** (show start instant and IANA time zone, `venue.ts`) is display only and never reaches cue times. A daylight-saving change can move a clock label, never a cue.

## Playback rules (`engine.ts`)
- **Order:** cues are ordered by tick, then `order`, then `id`. Inputs at one tick apply in `seq` order.
- **Advancing:** each advance covers the half-open window `[from, to)`. Pause, resume or any display rate never fires a cue twice.
- **Manual cues:** project time holds at the cue's tick until Go fires it. With nothing held, Go fires the earliest unfired manual cue already passed (for example after a seek). Otherwise Go is ignored and logged. Inputs are never queued.
- **Zone entry:** a cue fires only on an outside-to-inside change between presence inputs. Leaving never fires.
- **Seek:** no events are dispatched. Time cues before the target are "chased", meaning they count as fired for state. Anything at or after the target is forgotten and fires again when reached. Manual and zone cues are never chased.
- **Loop:** the loop range is `[start, end)`. Reaching `end` returns to `start` as a new pass, and every cue fired inside the range is rearmed.
- **Sampled state** is a pure function of the fire log and a tick.

## For S07 and S10
- `sampleTracks(score, fires, tick, param?)` returns every track's value at a tick, sorted by track ID.
- `gainAt(score, fires, tick)` returns the `gain` tracks only, as data.
- Both are pure functions of the score, the fire log (`Playback.fires`) and a tick. They need no clock and no audio or lighting output.

## Replay (`replay.ts`)
- **A record pins:** take ID and digest, score digest, asset digests, a seed, and the ordered inputs with `seq`, `pass`, `tick` and the optional recorded `wallMs`.
- **Refusal:** `replay` refuses any mismatch.
- **Driving:** replay drives the transport from simulated display updates at any rate. Inputs apply at their recorded project position, so cue order, resolved targets and sampled state at common ticks don't depend on the display rate.

## Walking through a score (#1224)

- **Where:** Guided's walk shows *Play cues* when the scene has cues. Nothing plays until it is pressed. *Reset cues*, or leaving the walk, puts the scene back. Nothing is saved.
- **Presence:** `walk-through.ts` tests where the feet are with the same zone test as VR, and sends an input only when the rooms change. Pressing *Play cues* inside a room counts as entering it. While the cues are paused nothing fires and no cue is used up; the room somebody stands in when they play on counts as entered then. After the end nothing fires.
- **Record:** every input is logged at its tick, so a walk replays to the same cues through `replay.ts`. Studio does not keep the log yet.
- **State:** `scene-state.ts` turns track values into what each object shows. It is pure.
  - An object goes with its parent, and a lamp with the bar it hangs on.
  - A lamp gives its own level times its bar's. A bar with no lamps shows its level itself.
- **Walking into things:** collisions and *What is ahead?* use the objects where the cues have put them. A floor that rises or sinks carries the person, up to one step at a time; a floor that goes lets them fall. A thing that moves sideways does not push or carry anybody. Somebody it covers can walk out towards the nearest free place, never through a wall that stands clear of them. A wall that a cue moves onto somebody counts as covering them, so they can come out on either side of it, also out of a closed room. Closed in by other things that stand clear, they stay where they are until something moves. On a slow device (about 10 frames a second) a lift that rises 3 m in a second or less leaves the person behind, and a room only 0.5 m deep can be missed at 6 m/s.
- **Making a cue:** *Change an object*, under *Timing and cue details*, makes an object appear, go or move when a visitor enters the stop's room.
- **Not yet:** no sound plays (#1114). Rehearse and the caption player still leave the view as it is.

## Rehearsal panel (#386)

`client/src/components/rehearsal/rehearsal-panel.tsx` is an isolated panel; mounting it in the Studio shell is S02's integration.

- **First path:** choose a stop, choose *Add light fade*, then *Play*. Play is refused (with a stated reason) until the score has a cue. The fade becomes a manual cue bound to the stop (`cue.stopId`), so playback holds there until *Go*.
- **Advanced controls** sit behind *Timing and cue details*. They cover:
  - frame snapping;
  - timecode (`HH:MM:SS:FF`, non-drop);
  - fade time of a light in seconds (1, 3, 5 or typed), kept as whole frames at the score's rate; the seconds and frames shown are the ones kept;
  - numeric envelope points;
  - trigger switch (manual or zone entry);
  - loop;
  - frame rate;
  - undo and redo;
  - cue sheet.

  A rejected edit keeps the last valid score and moves focus to the field. Re-committing an unchanged field is not an edit.
- **One clock** drives play and pause. Scrubbing seeks without dispatching cues. The *G* key fires Go unless focus is in a text field.
- **Review pins** are `{takeId, cueId, tick}` and reopen only in their own frozen take. A missing cue falls back to the pinned tick, with a notice. The review service is a `ReviewBoundary` port; the tests use a double.

### Changing the frame rate (#380)

*Frame rate* offers 23.976, 24, 25, 29.97, 30, 48, 50, 59.94 and 60. The person chooses what stays the same, and reads the effect before anything changes:

- **Keep the times:** a cue at 2 s stays at 2 s, and the score keeps its length. A time that no longer starts on a frame stays exactly where it is and is named, with the frame before it.
- **Keep the frame numbers:** a cue on frame 50 stays on frame 50. The length, loop, fades and moves all change with the rate.

Every rate offered lands on whole ticks. A time that has to be rounded to a tick is counted on the screen. *Undo* brings the earlier score back exactly, and a saved take keeps the rate it was saved with. A time, point or loop end between two frames is not moved by leaving its field; only retyping it is an edit.

`changeFrameRate` in `shared/playback/frame-rate.ts` is pure. It works on version 1 of the score.

## Continuity rules pinned by tests (`worker/test/playback-continuity.test.ts`)

- **Same-tick order:** an input logged at tick *t* applies before any time cue scheduled at *t*. Advance windows are half-open `[from, to)`, and replay applies inputs the same way. Two inputs at the same tick apply in their logged order. One presence input that enters several zones fires the zone cues in cue order.
- **Loop boundaries:** the loop end is exclusive. Reaching it wraps to the loop start in the next pass, so an input taken there is logged at `(pass + 1, loop.start)`. A time cue placed exactly at the loop end never fires while the section loops.
- **Scrubbing a hold:** scrubbing releases a manual hold without firing it. Scrubbing back before the cue holds there again. Scrubbing past it leaves it for the next Go.
- **Pins:** a pinned tick reopens exactly, even half-way through a frame. Timecode shows the frame the tick falls in.
- **Backgrounded tabs:** a background tab that resumes with one large step gives the same cues and samples as steady frames.
- **Removed targets:** replay against a take that lost a target is refused, naming the missing target. A similar object is never substituted.

## Review pins (#386 continuation)

The rehearsal adapter in `shared/playback/review-pin.ts` sends a pin
`{takeId, cueId, tick}` through a stop comment:
- **Request:** `POST /api/review/:token/comments` with `stopId`, retried under one `Idempotency-Key`.
- **Anchor:** the comment is anchored to the cue's journey stop.
- **Position:** carried in one readable line, `Playback: take <id> · cue <id> · tick <n> (HH:MM:SS:FF)`.
- **Reopening:** a comment reopens only in its own take, through `reopenPin`.
- **Client:** `client/src/components/rehearsal/review-link-boundary.ts` is the panel's `ReviewBoundary` over a comment link.

The adapter retries with the same reference line and remains available as an
unmounted rehearsal boundary. The review page's separate **Comment on a cue**
form records a structured playback anchor for any cue in the saved score.
See [cue comments](review-links.md#cue-comments-138) for the request, retry,
and comparison behavior.

## Q1 shared playback trace (#150)

`shared/playback/q1-trace.ts` runs one hold and release on the Q1 three-room transition. It uses S12's canonical IDs (#424 `q1-three-room/1`): `key-light`, `trk-key-fade` and `cue-hold-b`, at 24 fps, with a 48-frame transition and 48 kHz audio. Take B moves the hold by 1 s.

The trace records project ticks with their frame and sample numbers. It includes no wall time, display rate or hold length, so a 400 ms or a 10 s operator hold at 60, 90 or 144 Hz gives identical bytes.

Checkpoints cover transition frames 0–48:
- S07 uses the frame start ticks.
- S10 uses the sample offsets and the emitter gain. The gain lane ID `trk-emitter-speaker-gain` is proposed, not agreed.

The committed trace for take A is `tests/fixtures/playback/q1-trace-a.json`. Its canonical digest is `sha256:36c27e87…0230`; take B's is `sha256:d3ebd695…97c1`.

This is engine fixture evidence, not a receiver pass. It carries no take digest until #374 lands.


## Explicit 48 kHz v2 compatibility port (#380)

Historical `playback-score` v1 uses705,600,000 ticks/second. It is unchanged;
no stored scene, take, review anchor, default reader or UI is silently relabelled.
The current work order requires48,000 ticks/second. `score48.ts` therefore adds
an explicit version2 with `ticksPerSecond:48000`, its own schema, empty score,
integer clock, replay record/evaluator and compatibility adapters. Existing v1
readers still report version 2 as unsupported. The scene setting registry admits
both validated versions for native take sealing.

`legacyToScore48` refuses any unrepresentable tick (not divisible by14700).
`score48ToLegacy` scales every duration, loop, time/manual/zone-entry trigger
and envelope-point offset exactly, validating against the existing v1 schema.
Neither conversion mutates the source. Track/cue/stop IDs and trigger/curve
semantics are preserved. The existing pure evaluator remains the internal
engine behind a checked unit boundary; callers never mix raw tick units.

`frameToTick48` uses absolute BigInt rational boundaries. `FrameClock48` keeps
the absolute frame index across batches. At30000/1001fps individual nearest
frame spans are1602,1601,1602,1601,1602 ticks; the five-frame total is exactly8008.
Rounding each frame to1602 would drift and is not used. At24fps frames24/48
are48000/96000 ticks. Unsupported timing/range is refused, never clamped.

`evaluateScore48` consumes ordered input IDs/sequence/wall ticks and a frozen
target-manifest port. Inputs on a boundary apply before the next half-open
advance's time cues, preserving v1 semantics. Duplicate delivery IDs with equal
content apply once; conflicting reuse refuses. Seeking reconstructs continuous
state but emits no skipped one-shot occurrence. Loop occurrences retain
unique `[pass,cueId,occurrenceIndex]` identities in the historical event log;
current chased state remains separate. Absolute display boundaries preserve
remainder at90Hz, which does not divide48000, instead of accumulating533-tick
rounded deltas. Pause and manual hold consume wall time without project time.

Versioned `scenographist.replay/2` pins the actual canonical score digest,
take identity/digest, asset-digest map, seed and copied ordered inputs. Replay
refuses changed values. Records/manifest/options are snapshotted before async
hashing. The evaluator consumes the `PlaybackManifest` port. Synthetic fixtures
use the local snapshot double.
Per replay:up to10,000 inputs/1million display frames/10,000 conservative loop
passes and100,000 conservative event budget; excessive micro-loops refuse
before expanding an unbounded event history.

Reproduce the observed fixture:

```sh
node --import tsx script/score48-fixture.ts > /tmp/score48-receipt.json
npm run test:worker -- worker/test/playback-score48.test.ts worker/test/playback-score.test.ts worker/test/playback-engine.test.ts worker/test/playback-replay.test.ts
```

`docs/playback/2026-12-15-score48.json` records equal60-second replay events,
occurrences and samples at30/90 displayHz with a recorded five-second pause.
It separately measures an actual host monotonic-clock pause:5006.51ms,459
observations, project tick48000 before/after. This is Node host-wall-time
proof, not browser UI, physical listening or headset evidence. The committed
fixture is synthetic and its frozen value is unchanged. Native frozen-take
score readback is available through the owner API. The v2 authoring and review
interfaces require their own integration.

## Playing a visit in Guided (#543, #137)

Under the object list, or in Precision under What a visitor sees, Guided plays the scene's stored score as written captions:
**Play visit**, a slider, the time and the total, and Previous and Next. It uses the
same engine and clock as Rehearse (`client/src/components/rehearsal/transport-clock.ts`)
and only reads: it saves nothing, makes no sound, and leaves the view and lights as they are.

The caption always follows from the time shown. It is what the visitor route already says
about the stop of the last cue reached: the stop's number and room, then the beat's
`intent` and `viewpoint`. A cue without a stop shows its label. Cues at one time show
together. A manual cue waits for **Go**; moving past one with the slider or Next counts as Go.
Cues that do not play here are listed with the reason. The visit pauses when the page is
left, falls more than a second behind, or is covered or closed, and when an edit
changes the score; it keeps its time. Changing between Guided and Advanced, or between
the phone and desktop layouts, starts it again.

A review link plays its frozen take with the same player; see
[review-links.md](review-links.md#playing-the-visit).
