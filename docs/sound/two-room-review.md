# Two-room doorway approximation: review steps (#417)

Status: **gated fixture**. `shared/sound/portal.ts` and `client/src/components/sound/portal-rehearsal.tsx` are not mounted anywhere. `portalGate` keeps the preview closed until two pieces of evidence are recorded: S1/T1 connected to a real frozen take, and the first listening pass. Mounting is S02's integration.

## What the approximation does
- **Scope:** one wall plane (`wall-ab`, x = 0) with one doorway (`door-ab`, z −0.5…0.5 m, y 0…2.1 m), one source and one listener. Algorithm: `direct-portal/1`.
- **Path states:**
  - `same_room`;
  - `through_opening`;
  - `through_closed_leaf`, which uses the leaf material's loss;
  - `through_wall`, which uses the wall material's loss;
  - `unknown`, when there is no doorway. The preview then falls back to distance only.
- **Gain:** the sound module's inverse distance model (ref 1 m, max 50 m, rolloff 1), multiplied by 10^(−loss/20). An unknown material gets no coefficient: the result is distance only, with a next action.
- **Onset:** distance × rate / 343 m/s, rounded to the nearest sample. 343 m/s is an authored value.
- **Edge tolerance:** 1 µm. **Gain comparison tolerance:** 0.01 dB.
- **Changes during a cue:** opening or closing ramps the gain linearly over 10 ms. The source never restarts.
- **Cache key:** SHA-256 over the project, geometry revision, wall, doorway (position and open state), the coefficients actually used, positions, distance model, rate, speed of sound, edge tolerance and algorithm.
- **Deferred:** reverberation, diffraction at the edges, multiple rooms and frequency dependence.

## Fixture expectations (derived by hand; see `client/src/test/sound/two-room.test.tsx`)
| Case | Path | Gain | Relative to open | Onset at 48 kHz |
| --- | --- | --- | --- | --- |
| Source (−3, 1.5, 0), listener (3, 1.5, 0), door open | through_opening | 1/6 | 0 dB | 840 samples |
| Same, door closed (authored 20 dB leaf) | through_closed_leaf | 1/60 | −20 dB | 840 |
| Doorway moved to z 1.5…2.5 (authored 45 dB wall) | through_wall | 1/6 · 10^(−45/20) | −45 dB | 840 |
| Listener (−1, 1.5, 0) | same_room | 0.5 | n/a | 280 |
| Listener (2, 1.5, 0.2) | through_opening | 1/√25.04 | n/a | round(√25.04 · 48000 / 343) |

These coefficients are illustrative values, authored for the test. **None is measured.**

## Steps for an independent sound designer (to run once the gate's evidence exists)
1. **Record the setup.** Use the frozen take ID and digest the rehearsal used, its geometry revision, and the algorithm version shown in the panel.
2. **Note the playback chain.** Write down the monitor path (speakers or headphones, model, interface, level reference) and the room you listen in. The tool does not record these.
3. **Choose the signal.** Use a nonmusical impulse or click train only. Play it with the doorway open, then closed, then open again with Undo.
4. **Judge each state by ear.** For each state, note whether the change is audible and in the expected direction, and whether there is a click, a doubled onset or a restart when toggling during the cue.
5. **Keep judgements separate.** Record your judgement as a listener observation, not as a measurement. Do not convert impressions into dB values.
6. **Measure, if you can.** With a measurement microphone, record level and onset at the listener position for each state. Name the microphone, its calibration and the analysis method. Leave these fields empty if not measured.
7. **Decide.** Choose one: the approximation is useful for rehearsal as is, useful with named caveats, or not useful. The decision is yours; the tool's numbers are predictions.

## What room measurements would support a future claim
- **Measured transmission loss:** per material and per frequency band, made to a named standard method, with the specimen and mounting described. A coefficient may only be labelled `measured` with its measurement reference.
- **Impulse responses:** recorded at the source and listener positions with the doorway open and closed, so that the predicted relative gain and onset can be compared within a declared tolerance.
- **Venue reverberation time:** needed before any reverberation is modelled. It is out of scope for `direct-portal/1`.
