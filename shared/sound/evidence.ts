/**
 * Offline spatial fixture (#387 acceptance rehearsal, fixture level only).
 *
 * One deterministic scenario with synthetic impulse signals, rendered by
 * offline.ts with the shared distance curve and panning. It records the
 * numbers #387 asks for: left/right and distance changes, a moving listener,
 * one zone trigger, a sync click, start/seek/end offsets and replay
 * stability. Every value is a property of this code on these inputs. It is not
 * a browser measurement, not a physical speaker or headphone check and not a
 * room measurement; those stay pending.
 */
import { DEFAULT_DISTANCE } from "./layout";
import {
  ROOM_ACOUSTICS,
  distanceGain,
  listenerFromCamera,
  type ListenerPose,
} from "./listener";
import {
  balanceDb,
  energy,
  lastOnset,
  maxDifference,
  onset,
  renderOffline,
  signals,
  type OfflineSource,
} from "./offline";
import type { TimeBase } from "./ports";
import { CueTransport, tickToSample, zoneEntries } from "./timing";

export const FIXTURE_RATE = 44100;
/** 1/240 000 s ticks: 44.1 kHz does not divide this evenly, which is the point. */
export const FIXTURE_TIME_BASE: TimeBase = {
  ticksPerSecond: 240000,
  frameRate: { numerator: 25, denominator: 1 },
};
const SECOND = FIXTURE_TIME_BASE.ticksPerSecond;
const sample = (tick: number) =>
  tickToSample(tick, FIXTURE_TIME_BASE, FIXTURE_RATE);
const facingNorth = (x: number, z = 0): ListenerPose =>
  listenerFromCamera({ position: [x, 1.6, z], target: [x, 1.6, z - 1] });
const db = (v: number) => Math.round(v * 1e6) / 1e6;

function point(
  id: string,
  x: number,
  z: number,
  samples: Float32Array,
  startSample = 0,
): OfflineSource {
  return {
    id,
    samples,
    startSample,
    gainDb: 0,
    placement: {
      kind: "point",
      position: { x, y: 1.6, z },
      distance: DEFAULT_DISTANCE,
    },
  };
}

export function runOfflineFixture() {
  const frames = FIXTURE_RATE; // one second
  const train = () => signals.impulseTrain(frames, 441, 0.5); // 100 impulses per second, nonmusical

  // 51–53: one source left of the listener, then the mirrored position on the right.
  const left = renderOffline({
    frames,
    sources: [point("left", -2, -2, train())],
    listenerAt: () => facingNorth(0),
  });
  const right = renderOffline({
    frames,
    sources: [point("right", 2, -2, train())],
    listenerAt: () => facingNorth(0),
  });
  const both = renderOffline({
    frames,
    sources: [point("left", -2, -2, train()), point("right", 2, -2, train())],
    listenerAt: () => facingNorth(0),
  });
  const leftBalance = balanceDb(left.left, left.right);
  const rightBalance = balanceDb(right.left, right.right);

  // 54: the same source at the reference distance and 4 m away, straight ahead.
  const near = renderOffline({
    frames,
    sources: [point("near", 0, -1, train())],
    listenerAt: () => facingNorth(0),
  });
  const far = renderOffline({
    frames,
    sources: [point("far", 0, -4, train())],
    listenerAt: () => facingNorth(0),
  });
  const nearFarEnergy =
    (energy(near.left) + energy(near.right)) /
    (energy(far.left) + energy(far.right));
  const expectedNearFar =
    (distanceGain(1, DEFAULT_DISTANCE) / distanceGain(4, DEFAULT_DISTANCE)) **
    2;

  // 55: the listener walks from x = −6 to x = +6 past both sources in one second.
  const walkX = (s: number) => -6 + (12 * s) / frames;
  const walk = renderOffline({
    frames,
    sources: [point("left", -2, -2, train()), point("right", 2, -2, train())],
    listenerAt: (s) => facingNorth(walkX(s)),
  });
  const quarter = frames / 4;
  const walkBalance = [0, 1, 2, 3].map((q) => ({
    fromX: db(walkX(q * quarter)),
    toX: db(walkX((q + 1) * quarter)),
    balanceDb: db(
      balanceDb(walk.left, walk.right, q * quarter, (q + 1) * quarter),
    ),
  }));

  // Zone trigger on the walk path: entering a 2 m sound zone at x ∈ [−1, 1] fires a one-shot.
  const path = Array.from({ length: 49 }, (_, i) => ({
    tick: (i * SECOND) / 48,
    position: { x: -6 + (12 * i) / 48, z: 0 },
  }));
  const zone = {
    id: "sound_zone",
    outline: [
      { x: -1, z: -1 },
      { x: 1, z: -1 },
      { x: 1, z: 1 },
      { x: -1, z: 1 },
    ],
  };
  const entries = zoneEntries(path, [zone]);
  const zoneCueTick = entries[0].tick;
  const zoneRender = renderOffline({
    frames,
    sources: [
      {
        ...point("zone_fx", 0, -1, signals.impulse(64)),
        startSample: sample(zoneCueTick),
      },
    ],
    listenerAt: (s) => facingNorth(walkX(s)),
  });

  // 56: a sync click on both channels at tick 0.
  const click = renderOffline({
    frames,
    sources: [
      {
        id: "sync",
        samples: signals.impulse(1),
        startSample: sample(0),
        gainDb: 0,
        placement: { kind: "ambient" },
      },
    ],
    listenerAt: () => facingNorth(0),
  });

  // 57: seek to 0.25 s, then a click cued at 0.7 s (a tick 44.1 kHz cannot hit exactly).
  const seekTick = SECOND / 4;
  const clickTick = Math.round(SECOND * 0.7) + 3;
  const transport = new CueTransport([
    { id: "click", emitterId: "sync", tick: clickTick, kind: "one_shot" },
  ]);
  transport.play();
  transport.seek(seekTick);
  const fired = transport.advance(SECOND);
  const afterSeek = renderOffline({
    frames,
    sources: fired.map((f) => ({
      id: f.cueId,
      samples: signals.impulse(1),
      startSample: sample(f.tick) - sample(seekTick),
      gainDb: 0,
      placement: { kind: "ambient" as const },
    })),
    listenerAt: () => facingNorth(0),
  });
  const expectedSeek = sample(clickTick) - sample(seekTick);

  // 58: a click at the last tick of a ten-minute run, placed from its absolute tick.
  const runTicks = SECOND * 600;
  const endTick = runTicks - 1;
  // Independent of tickToSample: plain floor of the exact product (both factors are small enough to be exact).
  const expectedEnd = Math.floor((endTick * FIXTURE_RATE) / SECOND);
  const endWindow = 128;
  const windowStart = expectedEnd - (endWindow - 1);
  const end = renderOffline({
    frames: endWindow,
    sources: [
      {
        id: "end",
        samples: signals.impulse(1),
        startSample: sample(endTick) - windowStart,
        gainDb: 0,
        placement: { kind: "ambient" },
      },
    ],
    listenerAt: () => facingNorth(0),
  });
  const observedEnd = windowStart + (lastOnset(end.left, 0.5) ?? -1);

  // 59: render the two-source walk again and compare sample by sample.
  const replay = renderOffline({
    frames,
    sources: [point("left", -2, -2, train()), point("right", 2, -2, train())],
    listenerAt: (s) => facingNorth(walkX(s)),
  });

  return {
    kind: "offline-fixture",
    issue: 387,
    notAcceptance:
      "Fixture evidence from Scenographist's own offline renderer on synthetic impulse signals. Not a browser measurement, not a physical speaker or headphone check, and not a room measurement.",
    browserMeasured: false,
    physicalHeadphonesValidated: false,
    physicalSpeakersValidated: false,
    roomAcoustics: ROOM_ACOUSTICS.state,
    signals:
      "Impulse trains at 100 per second (amplitude 0.5), single-sample impulses and a one-sample sync click. No music, recordings or tones.",
    sampleRate: FIXTURE_RATE,
    timeBase: FIXTURE_TIME_BASE,
    distanceModel: { model: "inverse", ...DEFAULT_DISTANCE },
    panning: "equal power on the listener's horizontal plane",
    leftRight: {
      leftSource: { position: [-2, 1.6, -2], balanceDb: db(leftBalance) },
      mirroredRightSource: {
        position: [2, 1.6, -2],
        balanceDb: db(rightBalance),
      },
      mirrorErrorDb: db(leftBalance + rightBalance),
      bothSourcesBalanceDb: db(balanceDb(both.left, both.right)),
    },
    distance: {
      nearM: 1,
      farM: 4,
      measuredEnergyRatio: db(nearFarEnergy),
      expectedEnergyRatio: db(expectedNearFar),
      errorDb: db(10 * Math.log10(nearFarEnergy / expectedNearFar)),
    },
    movingListener: {
      path: "x from −6 to +6 m at z = 0, facing −Z, over one second",
      quarters: walkBalance,
    },
    zoneTrigger: {
      zoneId: zone.id,
      pathSampling:
        "listener position recorded every 1/48 s (0.25 m); the entry is the first recorded point inside",
      entries: entries.length,
      entryTick: zoneCueTick,
      expectedSample: sample(zoneCueTick),
      observedSample: onset(zoneRender.left, 1e-4),
    },
    syncClick: {
      expectedSample: 0,
      observedLeft: onset(click.left, 0.5),
      observedRight: onset(click.right, 0.5),
    },
    seek: {
      seekTick,
      clickTick,
      expectedOffsetSamples: expectedSeek,
      observedOffsetSamples: onset(afterSeek.left, 0.5),
      firedAfterSeek: fired.map((f) => f.cueId),
    },
    endOfRun: {
      runSeconds: 600,
      endTick,
      expectedSample: expectedEnd,
      observedSample: observedEnd,
      driftSamples: observedEnd - expectedEnd,
    },
    replay: {
      toleranceAbs: 0,
      maxDifferenceLeft: maxDifference(walk.left, replay.left),
      maxDifferenceRight: maxDifference(walk.right, replay.right),
    },
  };
}
export type OfflineFixtureRecord = ReturnType<typeof runOfflineFixture>;
