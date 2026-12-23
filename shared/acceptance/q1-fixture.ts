/**
 * Canonical identities for the #150 Q1 three-room acceptance fixture.
 *
 * Session 12 owns the cross-session receipt. #150 says to start from the
 * existing three-room installer fixture (tests/fixtures/experience/museum.json)
 * and add a framed opening, two exhibit instances, a route with a repeated
 * room, two cameras, two spatial emitters and one 48-frame, 24 fps transition.
 *
 * Names already used against this fixture are kept: the scene, zone, route
 * and object IDs come from museum.json, and the opening, exhibit, camera,
 * light, track, cue and take names come from Session 07's take fixture and
 * `s12-transition` shot plan (#418). Emitter IDs had no published owner name;
 * they are proposed here and stay open to Session 10 (#387).
 *
 * Authored values only. Nothing here is a measurement.
 */

export const Q1_FIXTURE_VERSION = "q1-three-room/1" as const;

export const Q1_FIXTURE = {
  version: Q1_FIXTURE_VERSION,
  base: { file: "tests/fixtures/experience/museum.json", sceneId: "authored-museum" },
  zones: ["zone-0", "zone-1", "zone-2"],
  route: {
    id: "route-0",
    /** Ordered visits, repeat included (#150: "store a route as ordered visits, including revisits"). */
    visits: ["zone-0", "zone-1", "zone-2", "zone-1"],
    /** The accessible route keeps museum.json's 2 m target width. */
    targetWidthM: "2",
  },
  /** museum.json objects kept with their IDs. */
  baseObjects: ["graphic", "screen", "speaker", "stand"],
  opening: {
    id: "opening",
    outer: { w: "3", h: "2", d: "0.10" },
    aperture: { A: { w: "2.00", h: "1.5" }, B: { w: "2.20", h: "1.5" } },
    /** m³ of the frame, outer minus aperture through the depth. */
    volume: { A: "0.300", B: "0.270" },
  },
  /** Two instances of one exhibit mesh. */
  exhibits: { meshId: "exhibit", instances: ["exhibit-1", "exhibit-2"] },
  cameras: ["cam-1", "cam-2"],
  emitters: [
    { id: "emitter-speaker", anchorObjectId: "speaker", owner: "proposed by S12; open to S10 (#387)" },
    { id: "emitter-exhibit-2", anchorObjectId: "exhibit-2", owner: "proposed by S12; open to S10 (#387)" },
  ],
  transition: {
    light: "key-light",
    track: "trk-key-fade",
    cue: "cue-hold-b",
    shotId: "s12-transition",
    rate: { num: 24, den: 1 },
    /** Zero-based, inclusive first and last frame of the 48-frame transition, counted from the cue's release. */
    frames: { first: 0, last: 47 },
    audioSampleRate: 48000,
    /** B retimes the cue by this many seconds. */
    bShiftSeconds: 1,
    /** Project time where the cue holds and is released (#150: a cue at 1 s is frame 24 and sample 48,000). */
    hold: {
      A: { seconds: 1, frame: 24, sample: 48_000 },
      B: { seconds: 2, frame: 48, sample: 96_000 },
    },
    /**
     * The key light's level from the release, over the whole transition. The
     * level is a fraction of the light's authored intensity. #150 gives the
     * length; the linear rise is S09's landed trace (#436).
     */
    fade: { startsAt: "release", frames: 48, curve: "linear", from: 0, to: 1 },
  },
  takes: {
    A: { takeId: "take-a", sceneRevision: 7 },
    B: { takeId: "take-b", sceneRevision: 8 },
  },
  /** What B changes relative to A (#150 A/B proof). Everything else keeps its ID and value. */
  bChanges: ["opening aperture width 2.00 → 2.20 m", "one emitter repositioned", "cue shifted by 1 s"],
} as const;

/** Every stable ID a receiver must carry, by kind. */
export function q1Identities() {
  const f = Q1_FIXTURE;
  return {
    scene: [f.base.sceneId],
    zones: [...f.zones],
    routes: [f.route.id],
    objects: [...f.baseObjects, f.opening.id, ...f.exhibits.instances],
    cameras: [...f.cameras],
    emitters: f.emitters.map((e) => e.id),
    tracks: [f.transition.track],
    cues: [f.transition.cue],
  };
}

/**
 * IDs and rates from older program fixtures that must not be mixed with this
 * receipt. Each is legitimate in its own suite; none identifies the Q1 take.
 */
export const RETIRED_FOR_Q1: { value: string; from: string }[] = [
  { value: "scene-three-room", from: "S09 #380 playback fixture (tests/fixtures/playback/three-room.ts)" },
  { value: "room-a", from: "S09 #380 playback fixture" },
  { value: "room-b", from: "S09 #380 playback fixture" },
  { value: "room-c", from: "S09 #380 playback fixture" },
  { value: "route-visit", from: "S09 #380 playback fixture" },
  { value: "cue-b-hold", from: "S09 #380 playback fixture" },
  { value: "scene_sound", from: "S10 #387 sound fixtures" },
  { value: "obj-entry-frame", from: "S12 #404 synthetic evidence test" },
  { value: "cam-arrival", from: "S12 #404 synthetic evidence test" },
  { value: "cue-transition", from: "S12 #404 synthetic evidence test" },
];

export interface FixtureClaim {
  sceneId: string;
  takeId: string;
  sceneRevision: number;
  ids: string[];
  /** Frame rate the evidence was produced at. */
  rate?: { num: number; den: number };
  /** Cue timing the evidence shows, in project frames at the Q1 rate. */
  timing?: { holdFrame: number; fadeFrames: number; fade: "up" | "down" };
}

/** Problems with a receipt that claims to be about the Q1 fixture. Empty means it names the canonical fixture. */
export function fixtureClaimProblems(c: FixtureClaim): string[] {
  const f = Q1_FIXTURE;
  const out: string[] = [];
  if (c.sceneId !== f.base.sceneId) out.push(`scene ${c.sceneId} is not ${f.base.sceneId}`);
  const take = Object.values(f.takes).find((t) => t.takeId === c.takeId);
  if (!take) out.push(`take ${c.takeId} is neither ${f.takes.A.takeId} nor ${f.takes.B.takeId}`);
  else if (take.sceneRevision !== c.sceneRevision) out.push(`take ${c.takeId} is revision ${take.sceneRevision}, claim says ${c.sceneRevision}`);
  for (const id of c.ids) {
    const old = RETIRED_FOR_Q1.find((r) => r.value === id);
    if (old) out.push(`${id} comes from ${old.from}, not the Q1 fixture`);
  }
  if (c.rate && (c.rate.num * f.transition.rate.den !== f.transition.rate.num * c.rate.den))
    out.push(`rate ${c.rate.num}/${c.rate.den} fps is not the Q1 ${f.transition.rate.num}/${f.transition.rate.den} fps`);
  if (c.timing) {
    const label = c.takeId === f.takes.A.takeId ? "A" : c.takeId === f.takes.B.takeId ? "B" : null;
    const { hold, fade, cue, track } = f.transition;
    if (label && c.timing.holdFrame !== hold[label].frame) out.push(`${cue} holds at frame ${c.timing.holdFrame}, take ${label} holds at frame ${hold[label].frame}`);
    if (c.timing.fadeFrames !== fade.frames) out.push(`${track} fades over ${c.timing.fadeFrames} frames, not ${fade.frames}`);
    if (c.timing.fade !== "up") out.push(`${track} fades ${c.timing.fade}, not up`);
  }
  return out;
}
