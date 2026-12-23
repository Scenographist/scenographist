# Frozen audiovisual rehearsal package

The offline package preserves the saved score in its original version and uses the pinned sound exchange and take revision. It contains the score, sound layout, CSV and JSON cue maps, optional localized WebVTT tracks and any authorized 48 kHz PCM WAV copies supplied by the operator. It can carry a pinned stereo preview mix and an independently encoded MP4 or WebM. Missing stems appear as null entries. Cue maps retain held and skipped occurrences. Captions are timed only for fired occurrences, and every essential cue requires an equivalent in each included caption language. [W3C WebVTT](https://www.w3.org/TR/webvtt1/)

```sh
node --import tsx script/offline-av.ts pack descriptor.json rehearsal.zip
node --import tsx script/offline-av.ts verify rehearsal.zip MANIFEST_SHA256
python3 scripts/sound/verify-av-sync.py --help
```

The descriptor accepts `take`, `score`, `scoreDigest`, `sound`, `soundDigest`, `occurrences` and `captions`. Supply `stems` as an array of `{assetId, version, path}`, where a null path records a missing copy. Optional `mix` and `picture` have a path and SHA-256, and picture also has an explicit media type. See the synthetic descriptor construction in [the fixture](../../tests/fixtures/offline-av.ts). The pack command refuses an existing output file and prints the manifest digest. Transfer that digest over a trusted path separate from the archive. Verification checks the archive inventory and frozen digests. The tool does not encode picture, grant media rights or have an equipment connection.

## Software qualification

- **#567** An independent FFmpeg 7.1 decode of a 20-second picture at 24 fps and two stereo WAV controls found ten exact offsets of 0 and +4,000 samples at 48 kHz (+83.333 ms). The expected signed left/right channel impulses and 96,000-sample seam matched. The [fixture receipt](2026-12-21-offline-av-sync.json) records the expected and observed offsets, the zero-sample tolerance and hashes. The local CLI also packed and verified the decoded picture, stereo WAV, caption track and cue map.
- **#387** Chromium exercised native preview onset, distance, listener turn, mute, solo, continuous gain ramps, pause and exact seek offsets. The same suite read the localized native WebVTT second occurrence while the held cue produced no caption. A later revision changed the cue and localization without changing the original take's package.
- **#387 timing reference** The authored direct path covers 3.43 m at 343 m/s, giving 10 ms or 480 samples at 48 kHz. With the frozen cue at sample 48,000, Chromium rendered the left and right impulses at samples 48,480 and 48,481. The right channel carries a one-sample marker to reveal a channel swap. Reopening the ZIP and seeking to tick 47,900 moved the impulses to output samples 580 and 581 with the same channel order and −6 dB gain, even after the working stem bytes and gain changed. The fixture schedules the predicted delay explicitly and allows zero samples of timing error. [Browser fixture](../../tests/e2e/browser-frozen-sound-offset.spec.ts) · [Numeric receipt](frozen-stereo-offset.json)
- **#417** Native Chromium rendered the gated six-metre comparison at sample 5,640 in both conditions (sample 4,800 + 840) and measured −19.9999998 dB against the authored −20 dB (tolerances zero samples and 0.01 dB). The focused suite also checks the 10 ms ramp, undo, seek, geometry revisions, frozen state and unknown materials. These are software predictions. [Doorway review and listening procedure](two-room-review.md)

The venue six-by-ten marker runs, 30-minute drift record, released frozen-take audio, live mounting of the sound review and an independent listener's doorway evaluation remain open. The gate stays in place. Room acoustics remain unmeasured.
