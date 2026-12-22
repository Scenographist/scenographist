# Offline audio synthesis fixture

`makeSynthesisFixture` emits two authored, deterministic mono PCM16 WAVs at
48 kHz and 96,000 frames. An ambience stem exercises loop seams. A separate
one-shot stem is silent until sample 48,000. This fixture uses a declared
48,000-tick clock and leaves existing stored score clocks intact.

Run `npm run test:worker -- worker/test/synthesis-fixture.test.ts` to verify
WAV metadata, exact cue onset, seam bounds and amplitude. The result exercises
file and timing contracts with a CPU stimulus. Listening quality, true spatial
playback, model provenance and GPU latency still need separate evidence for #393.
