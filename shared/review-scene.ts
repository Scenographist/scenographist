/**
 * What a review link sends of its frozen take (#19): only what the review page
 * and its headset view use. Every part is written out field by field, so
 * something new in a scene stays with the designer until it is added here.
 * The result is still a whole, valid scene: a field the page has no use for
 * holds an empty or neutral value where a reader refuses the scene without it.
 */
import { EXPERIENCE_KEY, experienceOf, type SavedExperiencePlan } from "./lens/experience/saved";
import { openingType } from "./lens/geometry";
import { unlistedMaterial } from "./materials";
import { NATIVE_COMPOSITION_KEY, nativeCompositionSchema, type NativeComposition } from "./native/composition";
import { nativeRecipeSchema, type NativeRecipe } from "./native/recipe";
import { PLAYBACK_SETTINGS_KEY, scoreOf, type Score } from "./playback/score";
import { SOUND_KEY, soundLayoutOf, type Emitter, type SoundLayout } from "./sound/layout";
import type { StemReference } from "./sound/ports";
import { blockoutSettings, paletteOf, PARTS_MATERIALS_KEY, type BlockoutSettings, type PartsMaterials, type Scene, type SceneMaterial, type SceneObject } from "./scene";

/** The params each kind is drawn from. A kind that is drawn from its size alone has none. */
export const REVIEW_PARAMS: Readonly<Record<string, readonly string[]>> = {
  box: [], wall: [], platform: [], ramp: [], column: [], volume: [], figure: [], stepped_platform: [], masking: [],
  "native-cad": [], "source-element": [],
  // Whether it is a door or a window decides where light passes a wall; reviewObject works it out.
  opening: ["type"],
  stair: ["riser", "going"],
  part: ["meshRef", "hidden", "materialId"],
  world: ["quality", "state", "clip", "exposure", "tint", "pointCount", "byteSize", "splatKey", "colliderKey", "showCollider", "metricScale", "groundOffset", "flipY", "yaw"],
  camera: ["sensorWidth", "sensorHeight", "focalLength", "aspect"],
  led_wall: ["radius", "height", "arc"],
  seating_block: ["rows", "seatsPerRow", "rowSpacing", "seatSpacing", "floorLevel", "risePerRow", "eyeHeight", "firstRow", "firstSeat"],
  lighting_position: ["type", "length"],
  // Its body, and how bright, wide, warm and patterned its light is. Not its patch, purpose or zoom range.
  fixture: ["type", "focus", "colour", "beamAngle", "fieldAngle", "lumens", "level", "colourTemperature", "gobo", "goboTurn"],
  loudspeaker: ["type", "horizontalAngle", "verticalAngle"],
  projector: ["throwRatio", "shiftX", "shiftY", "pixelsWide", "pixelsHigh"],
  projection_surface: ["type", "projection"],
  led_screen: ["cabinetWidth", "cabinetHeight", "pixelsWide", "pixelsHigh"],
  truss: ["type", "section"],
  rigging_point: [],
  // Lines are drawn between objects that are sent already. Not a cable's spare length.
  hoist: ["pointIds", "loadId"],
  cable: ["type", "fromId", "toId", "level", "bend"],
  distribution: ["type"],
  standing_area: ["density", "eyeHeight"],
};

/** What each native shape is built from, besides its width, height and depth. */
const REVIEW_SHAPES: Readonly<Record<NativeRecipe["kind"], readonly string[]>> = {
  panel: [], platform: [], frame: ["openingWidth", "openingHeight"], pipe: [],
  truss: ["form", "section"], drape: ["folds", "thickness"], cyclorama: ["thickness"], deck: ["topThickness", "legSize"],
  seating: ["rows", "seatsPerRow", "rise"], led_panels: ["columns", "rows"], curved_screen: ["arc"],
};

/** The colours in use, under made-up ids: a material's name can be anything the designer wrote. */
function reviewMaterials(scene: Scene) {
  const known = new Map(paletteOf(scene)?.materials.map((m) => [m.id, m]));
  const used = new Map<string, SceneMaterial>();
  const idFor = (key: string | null | undefined) => {
    if (key == null) return null;
    let shown = used.get(key);
    if (!shown) {
      const { color, roughness, metalness } = known.get(key) ?? unlistedMaterial(key), id = `material-${used.size + 1}`;
      used.set(key, (shown = { id, name: id, color, roughness, metalness }));
    }
    return shown.id;
  };
  // A native part whose material is not in the palette is drawn in the plain colour.
  return { used, idFor, listed: (key: string | null) => (key !== null && known.has(key) ? idFor(key) : null) };
}
type Materials = ReturnType<typeof reviewMaterials>;

function reviewObject(o: SceneObject, { idFor }: Materials): SceneObject {
  const params = Object.fromEntries((REVIEW_PARAMS[o.kind] ?? []).filter((key) => key in o.params).map((key) => [key, o.params[key]]));
  if (o.kind === "part") params.materialId = idFor(o.params.materialId as string | null);
  // Read from the take: the role can be all that says it, and the role is not sent.
  if (o.kind === "opening") params.type = openingType(o);
  return {
    id: o.id, parentId: o.parentId, name: o.name, group: o.group, kind: o.kind, params,
    position: o.position, size: o.size, rotation: o.rotation, asset: o.asset, material: idFor(o.material),
    visible: o.visible, provenance: o.provenance, status: o.status,
    role: "", notes: null, locked: false,
  };
}

/** The journey: rooms, routes and stops. What was written for a stop (`beats`) is decided on its own, in #1549. */
function reviewPlan(plan: SavedExperiencePlan): SavedExperiencePlan {
  return {
    version: plan.version, units: plan.units, profile: plan.profile, venue: plan.venue, grid: plan.grid,
    zones: plan.zones.map((z) => ({ id: z.id, name: z.name, kind: z.kind, outline: z.outline, objectIds: [], notes: "" })),
    routes: plan.routes.map((r) => ({
      id: r.id, name: r.name, points: r.points, targetWidthM: r.targetWidthM, assumedSpeedMps: null,
      waypointIds: r.waypointIds, segmentIds: r.segmentIds, zoneIds: r.zoneIds, stopIds: r.stopIds,
      beats: r.beats?.map((b) => ({
        stopId: b.stopId, intent: b.intent, viewpoint: b.viewpoint, cameraId: b.cameraId, reveal: b.reveal, durationTicks: b.durationTicks,
        cueId: b.cueId, skipToStopId: b.skipToStopId, stepFreeAlternative: b.stepFreeAlternative,
      })),
    })),
    pointsOfInterest: [], equipment: [], sequence: [],
  };
}

/** The cues a client can comment on, by name and time. The levels and what they drive are not sent. */
function reviewScore(score: Score): Score {
  return {
    version: score.version, frameRate: score.frameRate, durationTicks: score.durationTicks, loop: null, tracks: [],
    cues: score.cues.map(({ id, label, order, trigger: t }) => ({
      id, label, order,
      trigger: t.type === "zone-entry" ? { type: t.type, zoneId: t.zoneId, after: t.after, rearm: "once" } : { type: t.type, at: t.at },
      changes: [],
    })),
  };
}

function reviewNative(world: NativeComposition, { listed }: Materials): NativeComposition {
  return {
    version: world.version, units: world.units, id: world.id, revision: world.revision,
    definitions: world.definitions.map((d) => {
      const common = { version: d.version, units: d.units, id: d.id, revision: d.revision, name: d.kind, kind: d.kind, width: d.width, height: d.height, depth: d.depth };
      const all: Record<string, unknown> = d;
      return nativeRecipeSchema.parse({ ...common, ...Object.fromEntries(REVIEW_SHAPES[d.kind].map((key) => [key, all[key]])) });
    }),
    instances: world.instances.map((i) => ({
      id: i.id, definitionId: i.definitionId, parentId: i.parentId, position: i.position, rotation: i.rotation, locked: false,
      materialOverrides: Object.fromEntries(Object.entries(i.materialOverrides).map(([feature, key]) => [feature, listed(key)])),
    })),
  };
}

/** Where each sound plays and how loud. The audio is asked for by itself, and only a released sound is given out. */
function reviewSound(layout: SoundLayout): SoundLayout {
  const stem = ({ assetId, version, sha256 }: StemReference): StemReference => ({ assetId, version, sha256 });
  const emitter = (e: Emitter): Emitter => {
    const common = { id: e.id, name: e.name, gainDb: e.gainDb, muted: e.muted };
    if (e.kind === "ambient") return { kind: e.kind, ...common, stem: stem(e.stem) };
    const placed = { ...common, anchorObjectId: e.anchorObjectId, position: e.position, distance: e.distance };
    if (e.kind === "point") return { kind: e.kind, ...placed, stem: stem(e.stem) };
    return {
      kind: e.kind, ...placed, stems: e.stems.map(stem), region: e.region, interval: e.interval,
      gainVaryDb: e.gainVaryDb, pitchVary: e.pitchVary, seed: e.seed,
    };
  };
  return { version: layout.version, units: layout.units, upAxis: layout.upAxis, handedness: layout.handedness, emitters: layout.emitters.map(emitter) };
}

/** A setting this version cannot read is left out: the page cannot read it either. */
function readPlan(scene: Scene) {
  try { return experienceOf(scene); } catch { return null; }
}

export function reviewScene(scene: Scene): Scene {
  const materials = reviewMaterials(scene);
  const objects = scene.objects.map((o) => reviewObject(o, materials));
  const { centreLine, settingLine, northAngle } = blockoutSettings(scene);
  const blockout: BlockoutSettings = { structureLocked: false, centreLine, settingLine, northAngle };
  const settings: Scene["settings"] = { blockout };
  const native = nativeCompositionSchema.safeParse(scene.settings[NATIVE_COMPOSITION_KEY]);
  if (native.success) settings[NATIVE_COMPOSITION_KEY] = reviewNative(native.data, materials);
  const plan = readPlan(scene), score = scoreOf(scene), sound = soundLayoutOf(scene);
  if (plan) settings[EXPERIENCE_KEY] = reviewPlan(plan);
  if (score.status === "ok") settings[PLAYBACK_SETTINGS_KEY] = reviewScore(score.score);
  if (sound.state === "present") settings[SOUND_KEY] = reviewSound(sound.layout);
  if (materials.used.size) settings[PARTS_MATERIALS_KEY] = { materials: Array.from(materials.used.values()), locked: false } satisfies PartsMaterials;
  return {
    id: scene.id, discipline: scene.discipline, bounds: scene.bounds, revision: scene.revision, settings, objects,
    // The page names the scene from the link. The title in a take can be an older, working one.
    title: "", projectId: "",
  };
}
