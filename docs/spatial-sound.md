# Spatial sound (#387)

This page covers the native spatial soundscape module. It ingests released stems by digest, places point sources and ambient beds, and gives a listener with distance attenuation. It also covers mute and solo, a stereo or generic-headphone browser preview, tick-based cue timing, and a frozen exchange for independent replay.

**Status:** fixture level. The module runs against local stand-ins for contracts that other sessions own (listed below). Nothing here has been measured in a browser, on physical speakers or headphones, or in a room.

## Files

| File | What it does |
|---|---|
| `shared/sound/ports.ts` | The narrow views S10 reads from S05 and S09. These are ports, not those owners' protocols. |
| `shared/sound/wav.ts` | PCM WAV metadata and sample reader. Also a 16-bit writer used only for silent and impulse test signals. |
| `shared/sound/stems.ts` | Resolves stems in a fixed order, with an actionable state at each failure: reference → project → S05 authority → bytes → SHA-256 → decode. |
| `shared/sound/layout.ts` | Emitters and the `sound` scene-setting value. Handles anchors, unit and axis conversion, and the silent versus unavailable status. |
| `shared/sound/listener.ts` | Camera listener pose, the inverse-clamped distance curve, equal-power panning, and the "room acoustics: unmeasured" label. |
| `shared/sound/mix.ts` | Mute and solo rules, gain envelopes and ramps. |
| `shared/sound/timing.ts` | Exact tick-to-sample conversion, the cue transport (seek, pause, loop), zone entries and late decode. |
| `shared/sound/offline.ts`, `evidence.ts` | Offline renderer, measurements and the fixture scenario. |
| `shared/sound/exchange.ts` | Frozen exchange `scenographist.sound-layout/v1`, keyed by take digest. |
| `client/src/lib/sound/preview.ts` | Web Audio preview. It starts only on a user activation and has one monitor bus. |
| `client/src/components/sound/sound-panel.tsx` | Sound-only panel: numeric positions, mute, solo and monitor choice. |
| `docs/sound/2026-12-11-offline-spatial-fixture.json` | Fixture record, written by `npx tsx scripts/sound/offline-fixture.ts`. |

## Rules

- **Coordinates.** Metres, Y up, right-handed. Rotation is degrees about X, then Y, then Z, as in `docs/scene-foundation.md`. An emitter may follow an *anchor* object; its position is then an offset in that object's frame. If the anchor is removed, the source stops and says so. It never jumps to its offset or the origin. Scene parenting is unchanged.
- **Distance.** The Web Audio `inverse` model with explicit limits: `gain = ref / (ref + rolloff · (clamp(d, ref, max) − ref))`. Gain is 1 at and inside the reference distance, so there is no singularity, and it holds at the far limit. The preview configures the same values on each panner.
- **Panning.** The offline renderer uses equal power on the listener's horizontal plane, even in angle from one side to the other as Web Audio is. Until 27 December 2026 it used the sine of the angle, so a source 45° to the side came out too far to that side. The preview uses `equalpower` for stereo and the browser's generic `HRTF` for headphones. Both labels say they have not been checked on physical devices.
- **Mute and solo.** Mute is saved with each emitter. Solo is a monitor selection and never changes saved mutes. A solo naming a deleted emitter is ignored.
- **Gain changes.** Gain is always ramped (at least 10 ms). Non-finite envelope or ramp values are refused.
- **Timing.** `sample = floor(tick · rate / ticksPerSecond)` is computed with integer arithmetic from absolute ticks, so there is no cumulative rounding.
  - Seeking never fires skipped one-shots.
  - A backward seek cancels scheduled playback and re-arms later cues.
  - A loop range is half-open `[start, end)` and fires each cue once per pass.
  - Zone entries are outside-to-inside transitions on a recorded path.
- **Silent versus unavailable.** A layout with no playing source is *silent by design*. A placed source whose stem cannot play is *unavailable* and is named. A take with no `sound` setting (every take before this module) has *no sound*.
- **Fail closed.** The exchange is refused if any stem is unauthorised, missing, altered or unreadable, or if any anchor is missing.

## Loudness, loop joins and preview copies (#1209)

`shared/sound/loudness.ts` and `proxy.ts` hold these. They are plain calculations. [Small copies for playing](#small-copies-for-playing-1209) says where their results are stored.

- **Loudness** is integrated loudness and true peak as ITU-R BS.1770 defines them. EBU Tech 3341 tests 1 to 5 are met within 0.1 LU at 44.1 and 48 kHz. A sound shorter than 0.4 s has no loudness figure.
- **Level gain** brings a bed to −30 LUFS and a one-shot to −20 LUFS, and never lifts a true peak above −1 dBTP. The levels are our own starting points, not a delivery standard. The file is not changed.
- **Loop join.** A loop is refused when its end meets its start with a bend more than twice any other within 20 ms, or with a level change over 6 dB. The old check allowed a fixed jump, so it refused good rain and wind. `crossfadeLoop` makes a seamless loop that is shorter by the length of the fade.
- **Limiter.** The preview mix passes through a soft limiter. Below 0.7 of full scale nothing changes, and nothing leaves above 0.98.
- **Preview copy.** An IMA ADPCM WAV, four bits a sample, at half the rate for stems at 44.1 kHz or more: about an eighth of a 16-bit master. Its length is within one frame of the master's. It is read by our own `decodeProxy`, because browsers do not decode this format. The WAV stays the master.

On 27 December 2026 four mixed signals were compared with other software. pyloudnorm 0.2 and ffmpeg's `ebur128` gave the same loudness within 0.05 LU and the same true peak within 0.1 dB. ffmpeg and libsndfile decoded the preview copies to exactly the same samples. Nobody has listened to the result.

## Scattered calls (#1208)

A third kind of source, `scatter`, plays many short calls from one editable entry, such as birds in a tree. It holds up to 16 recordings, the time between calls, a region, how much gain and pitch vary, and a seed.

- **Schedule.** `shared/sound/scatter.ts` works out each call from those settings in whole numbers: time in 1/48,000 s, place in millimetres, level in hundredths of a decibel and pitch in hundredths of a semitone. The same seed gives the same calls. With two or more recordings, none plays twice in a row. The rule is named `scenographist.scatter/v1`; a different rule needs a new name, or frozen takes would change.
- **In Studio.** *Scatter* beside a project sound makes one in the middle of the scene: one recording, a call every 3 to 9 seconds, in an area of 6 × 2 × 6 m. Its recordings, times, area and differences are edited in the sound panel. Only released sounds of the project can be added, each once. Changing the recordings stops a running preview.
- **Region.** A box around the source's position. It follows and turns with the object the source is attached to.
- **Preview.** Calls go on the audio clock four seconds ahead. Calls missed while the page slept are not played late. A change to the times or variation is heard when the preview is played again.
- **Exchange.** A layout with a scatter source is written as `scenographist.sound-layout/v2`, so an older reader refuses it instead of leaving the calls out. Other layouts stay v1. The sound list in a package has one row for each recording.
- **Not covered.** Calls start with the take and run to its end; no cue can start or stop them. `TakeScheduler` does not play them.

On 27 December 2026 Chromium rendered four seconds of calls. The result matched the offline renderer within 1e-8 without pitch changes and 2e-6 with them. The schedule also matches one worked out in Python from the written rule.

## What S10 needs from other owners

These requirements are returned to their owners. S10 does not edit their manifests or protocols.

**S05 · #374 / #363 (released assets and takes)**
1. A released asset reference naming `assetId`, `projectId`, an immutable integer `version`, the `sha256` of the bytes, `mediaType` and `byteLength` (`ReleasedAssetReference`).
2. An authority decision per read `{actorId, projectId, assetId, version}`, answering allowed or one of `not_project_member`, `version_not_released` or `asset_not_found`. S10 asks before reading any bytes.
3. A byte read by `assetId` and `version` that returns null when the bytes are absent.
4. A frozen take identity: `takeId`, a content `digest` of the frozen snapshot, and `sceneRevision`. Until A1 defines it, `localTakeIdentity` hashes the canonical snapshot JSON as a stand-in.
5. The layout is stored under the scene-setting key `sound`, registered in `shared/sound/registration.ts`. It holds stem references only; storing one does not show that the asset is released or readable.

**S09 · #380 (score and playback)**
1. An integer tick clock with an integer `ticksPerSecond` and a rational frame rate (`TimeBase`).
2. A loop policy as a half-open tick range (`LoopPolicy`).
3. Seek, pause and play events carrying the playhead tick. The `CueTransport` consumes these and does not define a score format.

## Integration still to do (owners of the shared files)

- Give Studio's sound panel real stems. It is mounted (#1148), saves through the normal scene batch and listens from the live camera, but no stem can be uploaded or played there yet, so every source reads as unavailable.
- Drive `CueTransport` from S09's playback engine once #380 lands.

## Evidence, and what it is not

`docs/sound/2026-12-11-offline-spatial-fixture.json` records these results (run again on 27 December 2026 after the panning fix):
- left and right balance, with mirror error 0 dB;
- near and far energy ratio 16 against an expected 16;
- a walk past both sources, swinging from +9.7 dB to −9.2 dB;
- one zone entry, firing on its expected sample;
- a sync click on sample 0;
- an offset after seek that matches its expected value;
- zero end-of-run drift after ten minutes at 44.1 kHz;
- a bit-identical replay.

These are properties of Scenographist's own renderer on synthetic impulse signals. **They are not acceptance.** The following are still pending and need a person and a device:
- browser output measured from the preview;
- listening on physical speakers or headphones;
- any room measurement (room acoustics are labelled unmeasured everywhere);
- a rehearsal with a frozen take from S05 and a tick stream from S09.

## Frozen take and S09 clock (12 December)

Code: `shared/sound/take-sound.ts`, `client/src/lib/sound/take-clock.ts`, `client/src/components/sound/take-sound-view.tsx`, `shared/sound/q1-record.ts`. Tests: `client/src/test/sound/take-sound.test.tsx`, `client/src/test/sound/take-clock.test.ts`. Fixture results, not acceptance.

- **One project, one frozen take.** `loadTakeSound` refuses a take of another project before any lookup. It reads the sound extension only from the take's snapshot, and resolves each distinct stem once through a `ReleaseAdapter` (S05's lookup; a local double in tests).
- **Per-source states.** A stem that cannot play is listed against its source with a next step: `pending_release` for an unreleased version, `unavailable` otherwise. The other sources still play, and with none playable the silent preview still works.
- **Mounting.** `TakeSoundView` wraps the landed panel for one take. Mounting it in the Studio shell is S02's integration, as for the rehearsal panel. Switching project or take remounts the panel, which closes the old audio context and stops its sources. Mute and solo here are listening choices; the frozen take is never written.
- **S09 clock.** `s09TimeBase` uses S09's 705,600,000 ticks per second and its rational frame rates. `soundFiresFromPlayback` maps S09's fire log (`Playback.fires`) to sound cues by stable cue ID. Chased fires after a seek never start a one-shot. `sustainedAfterSeek` names the beds that rejoin part-way in.
- **Scheduler.** `TakeScheduler` anchors to one clock reading: `AudioContext.currentTime`, or page time for the silent path. A start lands at `anchorTime + (sample(cueTick) − anchorSample) / rate`, from absolute ticks with loop passes unwrapped.
  - A second play for the same press schedules nothing.
  - A stem decoded late joins at its intended offset. While paused it waits for play.
  - A seek starts present beds at their offset, names missing ones, and never plays a skipped one-shot.
  - Known limit: when lookahead has crossed a loop end at the moment of a pause, the transport's pass label can run one ahead. Nothing sounds twice.
- **Q1.** `soundEvidence` builds a record with #404's `EvidenceRecord` fields for the `sound` target: onsets in samples, emitter positions with 0.01 m tolerance, and silent-fallback positions. It is declared structurally until #404 lands. Listener observations are a separate type and never a check.


## Actual native browser measurement (15 December2026)

`tests/e2e/browser-audio-numeric.spec.ts` bundles the existing production
`startPreview`, `resolveStem`, WAV and listener helpers into an isolated test
page. A genuine browser button activation starts the test. It uses native
Chromium `OfflineAudioContext` buffers, sources, gains, PannerNodes, listener
and rendered samples. Only the realtime resume/close lifecycle is adapted; these
contexts have no device playback. WAV bytes are generated synthetic mono PCM,
with their actual SHA checked by the normal stem reader. Authority/storage
remain explicit local ports, not production C1 admission or licensing proof.

Observed native output is committed in `docs/sound/2026-12-15-browser-audio.json`.
At48000Hz the single click begins and ends at sample48000, with exactly one
nonzero sample per channel. This corresponds to tick48000 at48000ticks/sec and
frame24 at24fps; it does not relabel legacy score v1. The1m peak is
.3535533845 per stereo channel,2m peak.1767766923; RMS ratio is exactly.5.
The asserted gain absolute tolerance is1e-6 and onset/offset error is0 samples.
The inverse reference model is specified in the [W3C PannerNode distance model](https://www.w3.org/TR/webaudio-1.0/#distance-models).

Eight native renders cover1m/2m, two aligned emitters, two distinct distances,
all-muted silence, independent mute leaving the other source intact, solo,
and a90degree listener turn. Muting one of two distinct sources leaves exactly
the2m response; solo leaves the1m response. Both sources schedule start0 and
retain sample48000 onset. A real listener pose helper supplies the complete
basis. Every preview is disposed twice safely after rendering. Blocked activation
constructs no context; damaged and absent WAV bytes return explicit states.

```sh
SCENOGRAPHIST_E2E_PORT=6036 npm run test:e2e -- tests/e2e/browser-audio-numeric.spec.ts tests/e2e/rehearsal-dock.spec.ts
```

Final result:2pass45.6s, Node22.23.4, Playwright1.65.2,
Chromium159.0.8154.6/macOSarm64. The other case is the existing real local
D1/R2 rehearsal stop→cue→save→reload workflow, with no unexpected writes.
All four TypeScript targets pass. Initial fixture typing omitted listener basis
metadata; the final fixture calls the production pose helper and reruns the
same numeric assertions. No production audio code or tolerance changed.

This closes the independent native-browser numeric gap, not S1 acceptance.
Actual released-audio/take authority,48k score integration, timed crossfade/
seek/pause on the browser rehearsal scheduler and real stereo/headphone or
headset listening remain. Pure scheduler tests are separate from these graph
measurements. No audible listening pass occurred, so #417's first-listening
gate remains unmet. No paid generation, deployment or device claim is made.

## Sounds of a project (#1113)

Code: `shared/sound/project-stems.ts`, `worker/services/sound-stems.ts`, `worker/routes/sounds.ts`, `client/src/lib/sound/project-stems.ts`. Table: `sound_stem_versions`.

A sound is an uploaded WAV with numbered versions. The bytes are a project file, so deleting, storage limits and the safety check work as for every other file.

| Request | Result |
| --- | --- |
| `GET /api/projects/:id/sounds` | Every version, newest first |
| `POST /api/projects/:id/sounds` | Raw WAV with `X-Filename`; 201 for a new draft, 200 when the project already has these bytes |
| `POST /api/projects/:id/sounds/:assetId` | The next version of that sound |
| `POST .../:assetId/:version/release` | Release it, with a statement of rights |
| `POST .../:assetId/:version/withdraw` | Stop every use of it. This cannot be undone |
| `GET .../:assetId/:version/audio` | The bytes, whole or one range. A withdrawn version is 404 |
| `GET .../:assetId/:version/preview` | The small copy a browser plays, made first when it is missing (#1209) |
| `GET /api/review/:token/sounds` | The sounds the link's take uses that are released now, without the project's name or its other sounds |
| `GET /api/review/:token/sounds/:assetId/:version/audio` | The same for a reviewer, only when the link's take uses this exact version and it is released now |
| `GET /api/review/:token/sounds/:assetId/:version/preview` | The small copy, under the same rule |

- **Formats.** PCM WAV (16, 24 or 32 bit) or 32-bit float, mono or stereo, up to 25 MB, 500 versions in a project. Everything else is refused in plain words and not stored.
- **Rights.** `basis` is `own`, `licensed` or `public_domain`; `holder` is required, and `licence` too when it is licensed. This is what the owner states. Nothing checks it, and it cannot be changed after release: withdraw the version and upload the sound again.
- **Reviewers.** A draft, a withdrawn sound, one the take does not use and one that never existed all give the same 404. Audio is never kept by the browser, so a withdrawal stops the next play. A preview that is playing stops within about half a minute (see #1114 below). Audio someone saved cannot be recalled.
- **Release ledger.** #363's `project_media_versions` records the safety check of the bytes, by digest. This table records the owner's decision about a sound and its rights. Both must allow a read.
- **After a database restore** a sound withdrawn since the backup is released again. The [withdrawal record](withdrawal-record.md) does not cover sounds yet, so withdraw it again by hand before reopening.
- **Playback.** `projectStemPorts(projectId)` gives `loadTakeSound` and `TakeSoundView` their `ReleaseAdapter`, `AssetAuthority` and `AssetBytes`.

### Small copies for playing (#1209)

Code: `worker/services/sound-previews.ts`. The copy is at `users/<owner>/projects/<project>/previews/<SHA-256 of the WAV>` in file storage, with the measured figures in its metadata. There is no table for it.

- **What it is.** The sound at half its rate (from 44.1 kHz up) in IMA ADPCM, about an eighth of a 16-bit WAV. The stored WAV stays the master. The sound exchange refuses a copy.
- **When it is made.** Right after an upload. Sounds stored before this, and copies that failed, are made at the first play. The largest file (25 MB) took about 3 seconds of computing here. The sound is read in parts, so the samples of a long one are never all in memory. The WAV itself and the copy are.
- **Who may read it.** Exactly who may read the WAV, decided again at each request. It goes with its file and with its project. It is not listed in Files and does not count towards the storage limit.
- **What the browser checks.** The answer names the sound the copy was made from, in `X-Sound-Sha256`. The browser cannot prove that from the bytes: it trusts the server for it. With another name, or a copy it cannot read, it loads the WAV and checks that against the digest in the take.
- **Level.** Studio shows loudness, peak and a waveform, and warns when the end does not meet the start. This is a warning, not a refusal: a door slam need not repeat. A new source starts at the gain for its kind, −30 LUFS when it plays on and −20 LUFS when it is called now and then, never above −1 dBTP. Sources already placed keep their level.

Not built: compressed formats. Export packages do not carry these records yet.

### In a scene, a take and a review link (#1114)

- **Studio.** Advanced, then Sound: upload a WAV, state the right to use it, and place it as a point source or everywhere. Placing, moving, muting and removing are ordinary scene edits, saved in the `sound` setting. A new source starts in the middle of the scene, 1.6 m up.
- **Takes.** A take keeps the layout it was frozen with. Later edits do not reach it.
- **Review links.** "Sound in this take" reads nothing until it is opened. It plays only released sounds and says which ones are not available. The reviewer can mute and solo, but not move a source. The camera is the listener.
- **Withdrawing** ends the next play everywhere, in frozen takes too. Studio and review links ask the server at every Play, and every half minute while playing. A preview stops when one of its sounds was withdrawn, the link was revoked, or the server cannot be asked. A sound can so go on for up to half a minute, plus the time the answer takes. This guards the page, not the bytes: someone who already has the audio can keep it.
- **Not done:** uploading a new version of a sound from Studio, cues and timing, and anything about how it sounds in a room. Decoded sounds stay in memory while the panel is open, and a preview holds a second copy of each file it plays, one per file and not per source. Since #1209 they are the half-rate copies: a 25 MB mono 16-bit file takes about 25 MB for each, so many long files are heavy.

`tests/e2e/sound-in-scene.spec.ts` takes a synthetic tone from a file on disk to a reviewer's browser. It shows that playing starts, not that it was heard.
