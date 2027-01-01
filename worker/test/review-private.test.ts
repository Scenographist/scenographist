import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import "../../shared/registrations";
import "../../shared/speckle-mapping";
import { kindRegistry, settingRegistry, type Scene, type SceneObject } from "../../shared/scene";
import { EXPERIENCE_KEY, savedExperienceSchema } from "../../shared/lens/experience/saved";
import { NATIVE_COMPOSITION_KEY, nativeCompositionSchema } from "../../shared/native/composition";
import { PLAYBACK_SETTINGS_KEY, scoreSchema } from "../../shared/playback/score";
import { SOUND_KEY, soundLayoutSchema } from "../../shared/sound/layout";
import { REVIEW_PARAMS } from "../../shared/review-scene";
import { savedPreset } from "../../tests/fixtures/experience/saved-preset";
import { createScene } from "./scene-fixtures";
import { json, registerUser, request, requestAs, resetDatabase, type TestUser } from "./helpers";

/** Every text no review page shows carries this word. */
const PRIVATE = "PRIVATE";
let owner: TestUser, scene: Scene;
beforeEach(async () => {
  await resetDatabase();
  owner = await registerUser("private-notes@example.test");
  scene = await createScene(owner);
});

const object = (id: string, kind: string, params: Record<string, unknown> = {}, over: Partial<SceneObject> = {}): SceneObject => ({
  id, parentId: null, name: `Shown ${id}`, group: "set", role: `${PRIVATE} role`, kind, params,
  position: { x: 0, y: 0.5, z: 0 }, size: { width: 1, depth: 1, height: 1 }, rotation: { x: 0, y: 0, z: 0 },
  status: "draft", asset: null, material: null, notes: `${PRIVATE} object note`, visible: true, locked: true, provenance: "exact", ...over,
});

/** A valid take that uses every part of a scene a designer can write in. */
function fullTake(): Scene {
  const plan = savedPreset(scene);
  plan.zones.forEach((z) => { z.notes = `${PRIVATE} zone note`; z.objectIds = ["wall"]; });
  plan.routes[0].beats = [{ stopId: "stop-arrival", intent: "Shown by #1549", viewpoint: "Shown by #1549", reveal: "hold", durationTicks: null, cueId: "cue", skipToStopId: null, stepFreeAlternative: null }];
  plan.pointsOfInterest = [{ id: "poi", name: `${PRIVATE} point`, position: { x: 0, z: 0 }, zoneId: null, objectId: null, kind: "display", assumedDwellSeconds: 60 }];
  plan.equipment = [{ id: "kit", objectId: "wall", zoneId: null, kind: "audio", ratedWatts: 500, powerSource: "owner-estimate", notes: `${PRIVATE} equipment note` }];
  plan.sequence = [{ zoneId: "zone-entry", assumedDurationSeconds: 90 }];
  const score = {
    version: 1, frameRate: { num: 25, den: 1 }, durationTicks: 48000, loop: { start: 0, end: 24000 },
    tracks: [{ id: "track", label: `${PRIVATE} track`, target: { kind: "object", id: "wall" }, param: "level", base: 0 }],
    cues: [
      { id: "cue", label: "Shown cue", order: 0, stopId: "stop-arrival", trigger: { type: "time", at: 0 }, changes: [{ trackId: "track", curve: "step", points: [{ at: 0, value: 1 }] }] },
      { id: "enter", order: 1, trigger: { type: "zone-entry", zoneId: "zone-entry", after: 0, rearm: "every-entry" }, changes: [] },
    ],
  };
  const native = {
    version: 1, units: "m", id: "world", revision: 0,
    definitions: [{ version: 1, units: "m", id: "panel", revision: 0, kind: "panel", name: `${PRIVATE} panel`, width: 1, height: 1, depth: 0.1 },
      { version: 1, units: "m", id: "screen", revision: 0, kind: "curved_screen", name: `${PRIVATE} screen`, width: 6, height: 3, depth: 0.1, arc: 90 }],
    instances: [{ id: "one", definitionId: "panel", parentId: null, position: [0, 0, 0], rotation: [0, 0, 0], locked: true,
      materialOverrides: { "native:panel:body": "oak" }, partEdits: { "native:panel:body": { name: `${PRIVATE} part`, locked: true } } }],
  };
  const stem = { assetId: "wind", version: 1, sha256: "a".repeat(64) }, distance = { refDistanceM: 1, maxDistanceM: 50, rolloff: 1 };
  const at = { anchorObjectId: "wall", position: { x: 1, y: 0, z: 0 }, distance, gainDb: -6, muted: false };
  const sound = { version: 1, units: "m", upAxis: "Y", handedness: "right", emitters: [
    { kind: "ambient", id: "bed", name: "Shown bed", stem, gainDb: 0, muted: true },
    { kind: "point", id: "horn", name: "Shown horn", stem, ...at },
    { kind: "scatter", id: "birds", name: "Shown birds", stems: [stem], ...at, region: { x: 2, y: 1, z: 2 }, interval: { min: 1, max: 4 }, gainVaryDb: 3, pitchVary: 2, seed: 7 },
  ] };
  soundLayoutSchema.parse(sound);
  savedExperienceSchema.parse(plan); scoreSchema.parse(score); nativeCompositionSchema.parse(native);
  return {
    ...scene, title: `${PRIVATE} working title`,
    // Any other setting, including one added later, holds only what must not arrive.
    settings: {
      ...Object.fromEntries(Array.from(settingRegistry.keys(), (key) => [key, { note: `${PRIVATE} ${key}` }])),
      blockout: { structureLocked: true, centreLine: 1, settingLine: 2, northAngle: 30 },
      "parts-materials": { locked: true, materials: [{ id: "oak", name: `${PRIVATE} supplier`, color: "#aa7744", roughness: 0.5, metalness: 0 }] },
      [EXPERIENCE_KEY]: plan, [PLAYBACK_SETTINGS_KEY]: score, [NATIVE_COMPOSITION_KEY]: native, [SOUND_KEY]: sound,
    },
    objects: [
      object("wall", "wall", {}, { material: "oak", asset: `users/${owner.id}/wall.glb` }),
      object("named", "box", {}, { material: `${PRIVATE} material by name` }),
      object("part", "part", { name: `${PRIVATE} part`, meshRef: 0, source: "manual", confidence: null, hidden: false, materialId: null, sourcePath: `${PRIVATE}/path` }, { parentId: "wall" }),
      object("sky", "world", { prompt: `${PRIVATE} prompt`, error: `${PRIVATE} error`, location: `${PRIVATE} place`, state: "empty", exposure: 1, tint: "#ffffff", clip: null }),
      object("lamp", "fixture", { type: "profile", purpose: `${PRIVATE} purpose`, mode: `${PRIVATE} mode`, channel: 7, universe: 1, address: 40, focus: { x: 0, y: 0, z: 0 }, colour: "#ffffff", beamAngle: 20, zoomMin: 10, zoomMax: 30, lumens: 9000, gobo: "bars" }),
      object("speaker", "loudspeaker", { type: "fill", horizontalAngle: 90, verticalAngle: 60, figures: { basis: "supplied", reference: `${PRIVATE} quote` } }),
      object("power", "distribution", { type: "dimmer", outlets: 12, figures: { basis: "supplied", reference: `${PRIVATE} quote` } }),
      object("run", "cable", { type: "data", fromId: "power", toId: "lamp", level: 0, bend: false, allowance: 2 }),
      object("crowd", "standing_area", { section: `${PRIVATE}`, density: 2, eyeHeight: 1.6 }),
      object("hatch", "opening", { remark: `${PRIVATE} remark` }, { parentId: "wall", role: `${PRIVATE} door`, position: { x: 0, y: 2, z: 0 } }),
      // A field that is new both on an object and in its params.
      { ...object("later", "stair", { riser: 0.2, going: 0.3, remark: `${PRIVATE} remark` }), remark: `${PRIVATE} remark` } as SceneObject,
    ],
  };
}

/** Every field in an answer, with array positions left out. */
function fields(value: unknown, at = ""): string[] {
  if (Array.isArray(value)) return value.flatMap((v) => fields(v, `${at}[]`));
  if (!value || typeof value !== "object") return [at];
  return Object.entries(value).flatMap(([key, v]) => fields(v, at ? `${at}.${key}` : key));
}
const unique = (value: unknown) => Array.from(new Set(fields(value))).sort();
const under = (prefix: string, names: string) => names.trim().split(/\s+/).map((n) => `${prefix}${n}`);

async function openLink(access: "view" | "comment") {
  const { takes } = await (await requestAs(owner, `/api/scenes/${scene.id}/takes`)).json() as { takes: { id: string }[] };
  const takeId = takes[0].id, stored = JSON.stringify(fullTake());
  await env.DB.prepare("UPDATE takes SET snapshot = ? WHERE id = ?").bind(stored, takeId).run();
  const made = await requestAs(owner, `/api/scenes/${scene.id}/review-links`, json("POST", { access, takeId }));
  return { takeId, stored, path: `/api/review/${(await made.json() as { token: string }).token}` };
}

it.each(["view", "comment"] as const)("a %s link gets nothing the review does not show, and the take is unchanged", async (access) => {
  const { takeId, stored, path } = await openLink(access);
  const opened = await request(path), text = await opened.text();
  expect(opened.status).toBe(200);
  expect(text).not.toContain(PRIVATE);
  if (access === "comment")
    for (const place of [{ stopId: "stop-arrival" }, { objectId: "wall", anchor: { x: 0, y: 0, z: 0 } }, { playback: { cueId: "cue", tick: 0 } }]) {
      const posted = await request(`${path}/comments`, json("POST", { authorName: "Ada", body: "Lower this", ...place }));
      expect(posted.status).toBe(201);
      expect(await posted.text()).not.toContain(PRIVATE);
    }
  expect(await (await request(`${path}/comments`)).text()).not.toContain(PRIVATE);
  const row = await env.DB.prepare("SELECT snapshot FROM takes WHERE id = ?").bind(takeId).first<{ snapshot: string }>();
  expect(row!.snapshot).toBe(stored);
  const own = await (await requestAs(owner, `/api/takes/${takeId}`)).json() as { snapshot: Scene };
  expect(own.snapshot).toEqual(JSON.parse(stored));
});

it("sends only the fields listed here: adding one is a decision about what a client may read", async () => {
  const { path } = await openLink("comment");
  const { link, scene: shown, ...rest } = await (await request(path)).json() as { link: object; scene: Scene };
  expect(unique(link)).toEqual(["access", "expiresAt", "sceneName", "takeDate", "takeId", "takeName"]);
  expect(rest).toEqual({ viewpoints: [], ar: {} });
  const { objects, settings, ...top } = shown;
  expect(top).toEqual({ id: scene.id, projectId: "", title: "", discipline: scene.discipline, bounds: scene.bounds, revision: scene.revision });
  // Names, places and looks; the words and the lock are blank.
  expect(unique(objects.map(({ params: _params, ...o }) => o))).toEqual(under("[].", `asset group id kind locked material name notes parentId
    position.x position.y position.z provenance role rotation.x rotation.y rotation.z size.depth size.height size.width status visible`));
  expect(objects.every((o) => o.role === "" && o.notes === null && !o.locked)).toBe(true);
  expect(Object.fromEntries(objects.map((o) => [o.id, o.params]))).toEqual({
    wall: {}, named: {}, part: { meshRef: 0, hidden: false, materialId: null }, sky: { state: "empty", exposure: 1, tint: "#ffffff", clip: null },
    lamp: { type: "profile", focus: { x: 0, y: 0, z: 0 }, colour: "#ffffff", beamAngle: 20, lumens: 9000, gobo: "bars" },
    power: { type: "dimmer" }, run: { type: "data", fromId: "power", toId: "lamp", level: 0, bend: false }, crowd: { density: 2, eyeHeight: 1.6 }, speaker: { type: "fill", horizontalAngle: 90, verticalAngle: 60 }, hatch: { type: "door" }, later: { riser: 0.2, going: 0.3 },
  });
  expect(Object.keys(settings).sort()).toEqual(["blockout", EXPERIENCE_KEY, NATIVE_COMPOSITION_KEY, "parts-materials", PLAYBACK_SETTINGS_KEY, SOUND_KEY].sort());
  expect(settings.blockout).toEqual({ structureLocked: false, centreLine: 1, settingLine: 2, northAngle: 30 });
  expect(objects.map((o) => o.material).slice(0, 2)).toEqual(["material-1", "material-2"]);
  expect(settings["parts-materials"]).toMatchObject({ materials: [{ id: "material-1", name: "material-1", color: "#aa7744" }, { id: "material-2", name: "material-2" }] });
  expect(settings[NATIVE_COMPOSITION_KEY]).toMatchObject({ definitions: [{ name: "panel" }, { name: "curved_screen", arc: 90 }], instances: [{ materialOverrides: { "native:panel:body": "material-1" } }] });
  expect(unique(settings[NATIVE_COMPOSITION_KEY])).toEqual([...under("definitions[].", "arc depth height id kind name revision units version width"), "id",
    ...under("instances[].", "definitionId id locked materialOverrides.native:panel:body parentId position[] rotation[]"), "revision", "units", "version"]);
  const plan = settings[EXPERIENCE_KEY] as { zones: { notes: string }[] };
  expect(plan).toMatchObject({ pointsOfInterest: [], equipment: [], sequence: [] });
  expect(plan.zones.every((z) => z.notes === "")).toBe(true);
  expect(unique(plan)).toEqual([...under("grid.", "origin.x origin.z spacing"), "profile",
    ...under("routes[].", `assumedSpeedMps beats[].cueId beats[].durationTicks beats[].intent beats[].reveal beats[].skipToStopId beats[].stepFreeAlternative
      beats[].stopId beats[].viewpoint id name points[].x points[].z segmentIds[] stopIds[] targetWidthM waypointIds[] zoneIds[]`),
    "units", "venue[].x", "venue[].z", "version", ...under("zones[].", "id kind name notes outline[].x outline[].z")]);
  // Each kind of source with all that playing it takes, and nothing about its file but which one it is.
  const placed = "anchorObjectId distance.maxDistanceM distance.refDistanceM distance.rolloff gainDb id kind muted name position.x position.y position.z";
  const file = "assetId sha256 version";
  expect((settings[SOUND_KEY] as { emitters: object[] }).emitters.map(unique)).toEqual([
    ["gainDb", "id", "kind", "muted", "name", ...under("stem.", file)],
    [...under("", placed), ...under("stem.", file)],
    [...under("", placed), ...under("", "gainVaryDb interval.max interval.min pitchVary region.x region.y region.z seed"), ...under("stems[].", file)].sort(),
  ]);
  // Cues to comment on; the levels and what they drive are empty.
  expect(settings[PLAYBACK_SETTINGS_KEY]).toEqual({
    version: 1, frameRate: { num: 25, den: 1 }, durationTicks: 48000, loop: null, tracks: [],
    cues: [
      { id: "cue", label: "Shown cue", order: 0, trigger: { type: "time", at: 0 }, changes: [] },
      { id: "enter", order: 1, trigger: { type: "zone-entry", zoneId: "zone-entry", after: 0, rearm: "once" }, changes: [] },
    ],
  });
});

it("leaves out a journey, cues, native parts or sound this version cannot read", async () => {
  const { path, takeId } = await openLink("view");
  const unread = { version: 99, note: PRIVATE };
  await env.DB.prepare("UPDATE takes SET snapshot = ? WHERE id = ?")
    .bind(JSON.stringify({ ...scene, settings: { [EXPERIENCE_KEY]: unread, [PLAYBACK_SETTINGS_KEY]: unread, [NATIVE_COMPOSITION_KEY]: unread, [SOUND_KEY]: unread } }), takeId).run();
  const { scene: shown } = await (await request(path)).json() as { scene: Scene };
  expect(Object.keys(shown.settings)).toEqual(["blockout"]);
});

it("has a decision for the params of every kind of object", () => {
  expect(Object.keys(REVIEW_PARAMS).sort()).toEqual(Array.from(kindRegistry.keys()).sort());
});
