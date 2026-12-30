/**
 * One way to place each production component (#1154): the palette's defaults,
 * plus where a piece goes when it belongs to another one. The command rail,
 * the MCP server and the authored rules all place through here, and no model
 * is needed. Positions are plain geometry, not a rigging or acoustic design.
 */
import { z } from "zod";
import { deg, rotate, type Vec3 } from "../lens/geometry";
import { ledWallExtent, sensorFormats } from "../lens/film/optics";
import { type CameraParams, type LedWallParams } from "../lens/film/schema";
import { defaultBar } from "../lens/stage/envelope";
import { HANG_DROP } from "../lens/stage/mounting";
import type { FixtureParams, LightingPositionParams, MaskingParams, SeatingBlockParams } from "../lens/stage/schema";
import { fixtureOnBar, seatingBlockSize } from "../lens/stage/sightlines";
import { modeChannels, occupiedPatch } from "../export/mvr";
import { SceneValidationError, type Scene, type SceneObject, type SceneObjectInput } from "../scene";
import { EQUIPMENT, equipmentEntry, placeEquipment } from "./catalogue";
import { paramsOf, type CableParams } from "./schema";

type Sized = Pick<Scene, "objects" | "bounds">;
/** A new object with the scene's usual defaults filled in. */
export function newObject(input: Pick<SceneObjectInput, "id" | "kind" | "name" | "params" | "position" | "size"> & Partial<SceneObjectInput>): SceneObjectInput {
  return { parentId: null, group: "set", role: input.kind.replace(/_/g, " "), rotation: { x: 0, y: 0, z: 0 }, status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false, ...input };
}
const count = (scene: Sized, kind: string) => scene.objects.filter((o) => o.kind === kind).length;
const letter = (n: number) => (n < 26 ? String.fromCharCode(65 + n) : String(n + 1));

/* ------------------------------------------------- stage and film builders */

const fixtureDefaults: Record<FixtureParams["type"], { beamAngle: number; colour: string; mode: string }> = {
  profile: { beamAngle: 26, colour: "#fff1d6", mode: "1ch" },
  fresnel: { beamAngle: 40, colour: "#ffe4b5", mode: "1ch" },
  wash: { beamAngle: 50, colour: "#ffffff", mode: "1ch" },
  "moving head": { beamAngle: 18, colour: "#e0f2fe", mode: "3ch" },
};
/** Next free DMX address after every slot in use, with room for `footprint` channels in one universe. */
export function nextPatch(fixtures: FixtureParams[], footprint = 1) {
  let end = 0;
  for (const f of fixtures) for (const s of occupiedPatch(f)) end = Math.max(end, (s.universe - 1) * 512 + s.slot);
  const room = 512 - (end % 512);
  const next = end + 1 + (room < footprint ? room : 0);
  return {
    channel: fixtures.reduce((m, f) => Math.max(m, f.channel), 0) + 1,
    universe: Math.floor((next - 1) / 512) + 1,
    address: ((next - 1) % 512) + 1,
  };
}
export function fixtureAt(bar: SceneObject, offset: number, type: FixtureParams["type"], existing: FixtureParams[], index: number, id: string) {
  const at = fixtureOnBar(bar, offset), d = fixtureDefaults[type];
  const params: FixtureParams = { type, mode: d.mode, ...nextPatch(existing, modeChannels(type).length), colour: d.colour, purpose: "", positionId: bar.id, offset, focus: { x: at.x, y: 0, z: 0 }, beamAngle: d.beamAngle };
  return newObject({ id, kind: "fixture", group: "lights", name: `${type} ${index}`, params, position: { x: at.x, y: at.y - HANG_DROP, z: at.z }, size: { width: 0.3, depth: 0.3, height: 0.4 } });
}
/** A light at the next free place along a bar, or at `offset`, with the next free patch. */
export function fixtureNext(scene: Pick<Scene, "objects">, bar: SceneObject, type: FixtureParams["type"], id: string, offset?: number) {
  const fixtures = scene.objects.filter((o) => o.kind === "fixture"), params = fixtures.map((f) => f.params as FixtureParams);
  const { length } = bar.params as LightingPositionParams, onBar = params.filter((f) => f.positionId === bar.id).length;
  return fixtureAt(bar, offset ?? Math.max(0, Math.min(length - 0.15, 0.5 + onBar * 0.75)), type, params, fixtures.length + 1, id);
}
export function lightingBar(scene: Sized, type: LightingPositionParams["type"], id: string) {
  const n = count(scene, "lighting_position"), { width, height, z } = defaultBar(scene, n), thick = type === "truss" ? 0.3 : 0.1;
  const y = type === "truss" ? Math.max(0.15, height - 0.1) : height;
  return newObject({ id, kind: "lighting_position", group: "lights", name: `LX ${n + 1}`, params: { type, label: `LX${n + 1}`, length: width, height: y } satisfies LightingPositionParams, position: { x: 0, y, z }, size: { width, depth: thick, height: thick } });
}
export function seatingBlock(scene: Sized, id: string) {
  const p: SeatingBlockParams = { section: letter(count(scene, "seating_block")), rows: 8, seatsPerRow: 12, rowSpacing: 0.9, seatSpacing: 0.55, floorLevel: 0, risePerRow: 0.2, eyeHeight: 1.15, firstRow: "A", firstSeat: 1 };
  const size = seatingBlockSize(p);
  return newObject({ id, kind: "seating_block", name: `Seating ${p.section}`, params: p, position: { x: 0, y: size.height / 2, z: scene.bounds.depth / 2 + 1 + size.depth / 2 }, size });
}
export function maskingPiece(scene: Sized, type: MaskingParams["type"], id: string) {
  const { width: w, height: h } = scene.bounds, border = type === "border";
  const p: MaskingParams = border ? { type, width: w, height: Math.min(1.5, h) } : { type, width: Math.min(1.5, w), height: Math.min(h, 6) };
  return newObject({ id, kind: "masking", name: border ? "Border" : "Leg", params: p, position: border ? { x: 0, y: h - p.height / 2, z: 0 } : { x: -w / 2 + p.width / 2, y: p.height / 2, z: 0 }, size: { width: p.width, depth: 0.05, height: p.height } });
}
export const defaultCamera: CameraParams = { sensorFormat: sensorFormats[0].name, sensorWidth: sensorFormats[0].width, sensorHeight: sensorFormats[0].height, focalLength: 35, focusDistance: 4, aperture: 2.8, aspect: "2.39:1" };
/** A new camera 2 m in front of the scene. */
export const cameraPiece = (scene: Sized, id: string) =>
  newObject({ id, kind: "camera", name: `Camera ${letter(count(scene, "camera"))}`, group: "cameras", params: defaultCamera, position: { x: 0, y: 1.6, z: scene.bounds.depth / 2 + 2 }, size: { width: 0.2, depth: 0.32, height: 0.18 } });
/** A half-cylinder with its centre of curvature at the stage centre, 6 m in radius or as large as the scene holds. */
export function ledWallPiece(scene: Sized, id: string) {
  const { width, depth, height } = scene.bounds, p: LedWallParams = { radius: Math.min(6, width / 2, depth / 2), height: Math.min(4, height), arc: 180 }, e = ledWallExtent(p);
  return newObject({ id, kind: "led_wall", name: `LED volume ${count(scene, "led_wall") + 1}`, params: p, position: { x: 0, y: e.height / 2, z: (e.zMin + e.zMax) / 2 }, size: { width: e.width, depth: e.depth, height: e.height } });
}

/* --------------------------------------------------------- the one step */

const LIGHTS = { "light-profile": "profile", "light-fresnel": "fresnel", "light-wash": "wash", "light-moving-head": "moving head" } as const;
const isLight = (type: string): type is keyof typeof LIGHTS => type in LIGHTS;
const OTHERS = ["lighting-bar", "truss", "light-profile", "light-fresnel", "light-wash", "light-moving-head", "seating", "masking-border", "masking-leg", "led-wall", "camera"] as const;
/** Every production component by the name a tool call uses. */
export const PLACEABLE = [...EQUIPMENT.map((e) => e.key), ...OTHERS] as unknown as [string, ...string[]];

const metres = z.number().finite().min(-10_000).max(10_000), length = z.number().finite().positive().max(1000);
const objectId = z.string().min(1).max(100);
export const placeInputSchema = z
  .object({
    type: z.enum(PLACEABLE),
    id: objectId.optional(),
    name: z.string().min(1).max(200).optional(),
    on: objectId.optional(),
    to: objectId.optional(),
    side: z.enum(["left", "right"]).optional(),
    along: z.number().finite().min(0).max(1000).optional(),
    position: z.object({ x: metres, y: metres, z: metres }).strict().optional(),
    turn: z.number().finite().min(-360).max(360).optional(),
    size: z.object({ width: length, depth: length, height: length }).strict().optional(),
  })
  .strict();
export type PlaceInput = z.infer<typeof placeInputSchema>;

const refuse = (message: string, ...objectIds: string[]): never => {
  throw new SceneValidationError([{ code: "invalid-operation", message, objectIds }]);
};
/** Turn about the vertical that points local +Z along a direction on the plan. */
const facingAlong = (d: Pick<Vec3, "x" | "z">) => (Math.hypot(d.x, d.z) < 1e-9 ? 0 : deg(Math.atan2(d.x, d.z)));
const upright = (o: SceneObject) => Math.abs(o.rotation.x) < 1e-6 && Math.abs(o.rotation.z) < 1e-6;
/** The same turn between -180 (not included) and 180. */
const halfTurn = (v: number) => 180 - ((((180 - v) % 360) + 360) % 360);
/** Kinds whose shape follows their box, so a size can be given at once. A bar takes its length from the width. */
const SIZED = new Set(["lighting_position", "projection_surface", "led_screen", "standing_area", "truss"]);

/** Square to a surface, on the side it shows, at the distance where the image just fits inside it. */
function atThrow(projector: SceneObjectInput, surface: SceneObject) {
  const p = paramsOf(projector, "projector")!, s = paramsOf(surface, "projection_surface");
  if (!s) return refuse(`${surface.name} is not a projection surface`, surface.id);
  if (!upright(surface)) return refuse(`${surface.name} is tilted; place the projector by position instead`, surface.id);
  const rear = s.projection === "rear" ? -1 : 1, n = rotate({ x: 0, y: 0, z: rear }, surface.rotation);
  const width = Math.min(surface.size.width, (surface.size.height * p.pixelsWide) / p.pixelsHigh);
  const away = surface.size.depth / 2 + width * p.throwRatio + projector.size.depth / 2, { x, y, z } = surface.position;
  return { position: { x: x + n.x * away, y, z: z + n.z * away }, turn: facingAlong({ x: -n.x, z: -n.z }) };
}

/** Build one component. Throws a SceneValidationError that says what is missing or cannot be done. */
export function placeComponent(scene: Sized, input: PlaceInput, id: string): SceneObjectInput {
  const { type, position, size } = input;
  const find = (ref: string) => scene.objects.find((o) => o.id === ref) ?? refuse(`Object not found: ${ref}`, ref);
  const on = input.on === undefined ? undefined : find(input.on), to = input.to === undefined ? undefined : find(input.to);
  let turn = input.turn, o: SceneObjectInput;

  if (isLight(type)) {
    const bar = on ?? scene.objects.find((x) => x.kind === "lighting_position");
    if (!bar) return refuse("A light needs a lighting bar or truss. Add one first.");
    if (bar.kind !== "lighting_position") return refuse(`${bar.name} is not a lighting bar`, bar.id);
    if (position || size || turn !== undefined || input.side || to) return refuse("A light hangs on its bar: give the distance along it instead of a position, size or side", bar.id);
    const long = (bar.params as LightingPositionParams).length;
    if (input.along !== undefined && input.along > long) return refuse(`${bar.name} is ${long.toFixed(2)} m long`, bar.id);
    o = fixtureNext(scene, bar, LIGHTS[type], id, input.along);
    return input.name ? { ...o, name: input.name } : o;
  }
  if (input.along !== undefined) return refuse("Only a light has a distance along a bar");

  const e = equipmentEntry(type), kind = e?.kind;
  o = e ? placeEquipment(scene, type, id)
    : type === "lighting-bar" ? lightingBar(scene, "bar", id) : type === "truss" ? lightingBar(scene, "truss", id)
    : type === "seating" ? seatingBlock(scene, id) : type === "led-wall" ? ledWallPiece(scene, id) : type === "camera" ? cameraPiece(scene, id)
    : maskingPiece(scene, type === "masking-border" ? "border" : "leg", id);
  if (input.side) {
    if (kind !== "loudspeaker" && type !== "masking-leg") return refuse("Only a loudspeaker or a masking leg takes a side");
    o = { ...o, position: { ...o.position, x: (input.side === "left" ? -1 : 1) * Math.max(0, scene.bounds.width / 2 - o.size.width / 2) } };
  }
  if (size) {
    if (!SIZED.has(o.kind)) return refuse(`The size of this component comes from its settings. Add it, then set them in the Inspector.`);
    // The underside stays where it was, except for a bar, which keeps its height.
    const y = o.kind === "lighting_position" ? o.position.y : o.position.y + (size.height - o.size.height) / 2;
    o = { ...o, size, position: { ...o.position, y } };
  }
  if (to && kind !== "cable") return refuse("Only a cable has a second end");

  let look: SceneObject | undefined;
  if (kind === "projector") {
    const surface = on ?? (position ? undefined : scene.objects.find((x) => x.kind === "projection_surface" && x.visible && upright(x)));
    if (surface) {
      const at = atThrow(o, surface);
      if (position) look = surface; else { o = { ...o, position: at.position }; turn ??= at.turn; }
    }
  } else if (kind === "cable") {
    if (to && !on) return refuse("A cable with one end starts there: use on");
    for (const end of [on, to]) if (end && (end.kind === "cable" || end.kind === "part")) return refuse(`A cable cannot end at ${end.name}`, end.id);
    if (on && on === to) return refuse("A cable needs two different ends", on.id);
    o = { ...o, params: { ...(o.params as unknown as CableParams), fromId: on?.id ?? null, toId: to?.id ?? null } };
    if (on && to) o.position = { x: (on.position.x + to.position.x) / 2, y: 0.075, z: (on.position.z + to.position.z) / 2 };
  } else if (kind === "hoist" && on) {
    if (["cable", "hoist", "rigging_point"].includes(on.kind)) return refuse(`A hoist cannot lift ${on.name}`, on.id);
    o = { ...o, position: { x: on.position.x, y: on.position.y + on.size.height / 2 + 0.5, z: on.position.z }, params: { ...o.params, loadId: on.id } };
  } else if (on) {
    if (!["seating_block", "standing_area", "loudspeaker", "camera"].includes(o.kind)) return refuse("This component is not placed on another one. Give a position instead.", on.id);
    look = on;
  }
  if (position) o = { ...o, position };
  // Audiences and cameras look along local -Z; everything else faces +Z.
  if (look) turn ??= facingAlong({ x: look.position.x - o.position.x, z: look.position.z - o.position.z }) + (["seating_block", "standing_area", "camera"].includes(o.kind) ? 180 : 0);
  if (turn !== undefined) o = { ...o, rotation: { x: 0, y: halfTurn(turn), z: 0 } };
  if (o.kind === "lighting_position") {
    if (o.position.y <= 0) return refuse("A lighting position must be above the floor");
    o = { ...o, params: { ...(o.params as LightingPositionParams), length: o.size.width, height: o.position.y } };
  }
  return input.name ? { ...o, name: input.name } : o;
}

/** The same call with everything the layout decided written in, so checking or applying it again gives the same piece. */
export function pinPlacement(input: PlaceInput, o: SceneObjectInput): PlaceInput {
  const { side: _side, ...rest } = input;
  if (o.kind === "fixture") {
    const p = o.params as FixtureParams;
    return { ...rest, id: o.id, name: o.name, on: p.positionId!, along: p.offset };
  }
  return { ...rest, id: o.id, name: o.name, position: o.position, turn: o.rotation.y };
}
