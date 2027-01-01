// MVR with GDTF fixture profiles for the stage lens (#16).
//
// MVR 1.6 (DIN SPEC 15801:2023-12), audited against gdtf.eu on
// 8 December 2026; generic first-party GDTF 1.2 profiles:
// - .mvr is a ZIP (STORE or DEFLATE only) with GeneralSceneDescription.xml at
//   the root; referenced .gdtf files sit at the root too, never in folders.
// - GeneralSceneDescription needs verMajor, verMinor, provider and
//   providerVersion; Scene > Layers > Layer > ChildList > Fixture.
// - A Fixture needs FixtureID, FixtureIDNumeric and UnitNumber; GDTFMode is
//   mandatory when GDTFSpec is given.
// - Matrix is {u}{v}{w}{origin}, right handed, Z up, millimetres. u, v and w
//   are where the object's own X, Y and Z axes point.
// - GDTF: a fixture's beam leaves along its own -Z (hanging, pointing down).
// - Address is the absolute 1-based DMX address with break="0".
// - .gdtf is a ZIP with description.xml at its root; FixtureType needs
//   AttributeDefinitions, Geometries and DMXModes in the spec's order.
// The GDTF profiles are generic, written by this module for the four fixture
// types, separated by beam angle; no third-party profile is redistributed.
// Independent parser tests are not professional application-import evidence.
// See docs/s08-mvr-validation.md for scope, source conventions and open gates.
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import type { Scene, SceneObject } from "../scene";
import { fixtureParamsSchema, lightingPositionParamsSchema, type FixtureParams, type LightingPositionParams } from "../lens/stage/schema";
import { absoluteAddress } from "../lens/stage/sightlines";
import { provenanceMark } from "./drawing";
import { csv } from "../lens/experience/packs";
import { v5 as uuidV5 } from "uuid";
import { mvrMatrix, mvrTransform } from "./mvr-transform";
import { boxGlb } from "./box-glb";
import { isTypedEquipment } from "../equipment/kinds";
import { equipmentText, readEquipment } from "../equipment/record";

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** Scene metres, Y up → MVR millimetres, Z up. */
const mvrPoint = (p: { x: number; y: number; z: number }) => [p.x * 1000, -p.z * 1000, p.y * 1000];
type V3 = [number, number, number];
const norm = (v: V3): V3 => {
  const largest = Math.max(...v.map(Math.abs));
  if (largest <= 1e-9) return [0, 0, 0];
  const scaled = v.map((component) => component / largest) as V3;
  const length = Math.hypot(...scaled);
  return scaled.map((component) => component / length) as V3;
};
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** Hanging orientation: the bar's turn about the vertical (scene Y = MVR Z). */
export function hangBasis(yawDegrees: number): [V3, V3, V3] {
  const t = (yawDegrees * Math.PI) / 180;
  return [[Math.cos(t), Math.sin(t), 0], [-Math.sin(t), Math.cos(t), 0], [0, 0, 1]];
}
/**
 * A fixed unit aimed at its focus: its -Z (the beam) points at the focus and
 * its X stays along the bar as far as the aim allows. Scene points in metres.
 */
export function aimBasis(from: { x: number; y: number; z: number }, to: { x: number; y: number; z: number }, yawDegrees: number): [V3, V3, V3] {
  const a = mvrPoint(from) as V3,
    b = mvrPoint(to) as V3;
  const beam = norm([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
  if (!Math.hypot(...beam)) return hangBasis(yawDegrees);
  const w: V3 = [-beam[0], -beam[1], -beam[2]];
  const along = hangBasis(yawDegrees)[0];
  let u = norm([along[0] - dot(along, w) * w[0], along[1] - dot(along, w) * w[1], along[2] - dot(along, w) * w[2]]);
  if (!Math.hypot(...u)) u = norm(cross(Math.abs(w[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0], w));
  return [u, cross(w, u), w];
}
/** Pan and tilt (degrees) that point a hanging head at its focus, for the record. */
export function panTilt(from: { x: number; y: number; z: number }, to: { x: number; y: number; z: number }, yawDegrees: number) {
  const [u, v, w] = hangBasis(yawDegrees);
  const a = mvrPoint(from) as V3,
    b = mvrPoint(to) as V3;
  const d = norm([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
  const local: V3 = [dot(d, u), dot(d, v), dot(d, w)];
  const r = (x: number) => Math.round(x * 10) / 10 + 0;
  return { pan: r((Math.atan2(local[1], local[0]) * 180) / Math.PI), tilt: r((Math.acos(Math.max(-1, Math.min(1, -local[2]))) * 180) / Math.PI) };
}
const zero = { x: 0, y: 0, z: 0 };
const namespace = "93892a24-43ef-50df-8bb8-c74a3272285a";
const stableId = (key: string) => uuidV5(key, namespace).toUpperCase();
/** Beam alignment in the fixture's own MVR frame. Reuses #55's focus
 * basis while retaining the full source mounting transform in Matrix. */
export function beamAlignment(f: SceneObject, bar?: SceneObject) {
  const p = f.params as FixtureParams;
  const aim = aimBasis(f.position, p.focus, bar?.rotation.y ?? f.rotation.y);
  const mount = mvrTransform(f).slice(0, 3) as V3[];
  const beam = aim[2].map((v) => -v) as V3;
  return { direction: mount.map((axis) => dot(axis, beam)), up: mount.map((axis) => dot(axis, aim[1])) };
}
/** sRGB hex → CIE 1931 xyY with Y in 0–100, the MVR colour form "x,y,Y". */
export function hexToCie(hex: string) {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const lin = c.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  const X = 0.4124 * lin[0] + 0.3576 * lin[1] + 0.1805 * lin[2],
    Y = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2],
    Z = 0.0193 * lin[0] + 0.1192 * lin[1] + 0.9505 * lin[2];
  const sum = X + Y + Z || 1;
  return `${(X / sum || 0.3127).toFixed(6)},${(Y / sum || 0.329).toFixed(6)},${(Y * 100).toFixed(6)}`;
}
const typeInfo: Record<FixtureParams["type"], { name: string; beamType: string; moving: boolean }> = {
  profile: { name: "Generic Profile", beamType: "Spot", moving: false },
  fresnel: { name: "Generic Fresnel", beamType: "Fresnel", moving: false },
  wash: { name: "Generic Wash", beamType: "Wash", moving: false },
  "moving head": { name: "Generic Moving Head", beamType: "Spot", moving: true },
};
export const gdtfFileName = (type: FixtureParams["type"], beamAngle?: number) =>
  `Scenographist@${typeInfo[type].name.replace(/ /g, "_")}${beamAngle === undefined ? "" : `_${beamAngle}deg`}.gdtf`;
function channel(attribute: string, offsets: readonly number[], geometry: string, dmxBreak = 1) {
  const range = attribute === "Pan" ? [-270, 270] : attribute === "Tilt" ? [-135, 135] : [0, 100];
  return `        <DMXChannel DMXBreak="${dmxBreak}" Offset="${offsets.join(",")}" Highlight="None" Geometry="${geometry}" InitialFunction="${geometry}_${attribute}.${attribute}.${attribute}">
          <LogicalChannel Attribute="${attribute}" Snap="No" Master="None" MibFade="0" DMXChangeTimeLimit="0">
            <ChannelFunction Name="${attribute}" Attribute="${attribute}" OriginalAttribute="" DMXFrom="0/${offsets.length}" Default="0/${offsets.length}" PhysicalFrom="${range[0]}" PhysicalTo="${range[1]}" RealFade="0" RealAcceleration="0"/>
          </LogicalChannel>
        </DMXChannel>`;
}
/** Channels per mode: dimmer for conventional units; dimmer, pan, tilt for a moving head. */
export function modeChannels(type: FixtureParams["type"]) {
  return typeInfo[type].moving ? ["Dimmer", "Pan", "Tilt"] : ["Dimmer"];
}
export function gdtfDescription(type: FixtureParams["type"], modes: string[], beamAngle: number, id: string, custom?: FixtureParams["authoredDmx"]) {
  const info = typeInfo[type];
  const attrs = custom?.channels ?? modeChannels(type).map((attribute, i) => ({ attribute, offsets: [i + 1], break: 1 }));
  const geometry = info.moving
    ? `<Geometry Name="Body" Model="Body"><Axis Name="Yoke" Model="Body"><Axis Name="Head" Model="Body"><Beam Name="Beam" Model="Body" BeamType="${info.beamType}" BeamAngle="${beamAngle}" FieldAngle="${beamAngle}" LampType="LED"/></Axis></Axis></Geometry>`
    : `<Geometry Name="Body" Model="Body"><Beam Name="Beam" Model="Body" BeamType="${info.beamType}" BeamAngle="${beamAngle}" FieldAngle="${beamAngle}" LampType="Discharge"/></Geometry>`;
  const featureGroups = info.moving
    ? `<FeatureGroup Name="Dimmer" Pretty="Dimmer"><Feature Name="Dimmer"/></FeatureGroup><FeatureGroup Name="Position" Pretty="Position"><Feature Name="PanTilt"/></FeatureGroup>`
    : `<FeatureGroup Name="Dimmer" Pretty="Dimmer"><Feature Name="Dimmer"/></FeatureGroup>`;
  const attributes = [
    `<Attribute Name="Dimmer" Pretty="Dim" Feature="Dimmer.Dimmer" PhysicalUnit="None"/>`,
    ...(info.moving
      ? [
          `<Attribute Name="Pan" Pretty="P" Feature="Position.PanTilt" PhysicalUnit="Angle"/>`,
          `<Attribute Name="Tilt" Pretty="T" Feature="Position.PanTilt" PhysicalUnit="Angle"/>`,
        ]
      : []),
  ].join("");
  const geometryFor = (a: string) => (a === "Pan" ? "Yoke" : a === "Tilt" ? "Head" : "Beam");
  const dmxModes = modes
    .map(
      (mode) => `    <DMXMode Name="${esc(mode)}" Geometry="Body">
      <DMXChannels>
${attrs.map(a => channel(a.attribute, a.offsets, geometryFor(a.attribute), a.break)).join("\n")}
      </DMXChannels>
      <Relations/>
      <FTMacros/>
    </DMXMode>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<GDTF DataVersion="1.2">
  <FixtureType Name="${info.name.replace(/ /g, "_")}" ShortName="${esc(info.name)}" LongName="${esc(info.name)}" Manufacturer="Scenographist" Description="Generic ${esc(type)} profile written by Scenographist" FixtureTypeID="${id}" Thumbnail="" RefFT="" CanHaveChildren="No">
    <AttributeDefinitions><FeatureGroups>${featureGroups}</FeatureGroups><Attributes>${attributes}</Attributes></AttributeDefinitions>
    <Wheels/>
    <PhysicalDescriptions/>
    <Models><Model Name="Body" Length="0.3" Width="0.3" Height="0.4" PrimitiveType="Cube"/></Models>
    <Geometries>${geometry}</Geometries>
    <DMXModes>
${dmxModes}
    </DMXModes>
    <Revisions/>
  </FixtureType>
</GDTF>
`;
}
/** Fixed, so the same rig always gives the same bytes. The recorded default
 * files were written on this date, so they stay valid. */
const ARCHIVE_DATE = new Date(2026, 11, 8);
export function gdtfFile(type: FixtureParams["type"], modes: string[], beamAngle: number, id: string, custom?: FixtureParams["authoredDmx"]) {
  return zipSync({ "description.xml": strToU8(gdtfDescription(type, modes, beamAngle, id, custom)) }, { mtime: custom ? new Date(2000, 0, 1) : ARCHIVE_DATE });
}
function addressesFor(p: FixtureParams) {
  return [{ break: 1, universe: p.universe, address: p.address }, ...(p.authoredDmx?.additionalBreaks ?? [])]
    .sort((a, b) => a.break - b.break);
}
export function occupiedPatch(p: FixtureParams) {
  const breaks = new Map(addressesFor(p).map(b => [b.break, b]));
  const channels = p.authoredDmx?.channels ?? modeChannels(p.type).map((attribute, i) => ({ attribute, offsets: [i + 1], break: 1 }));
  return channels.flatMap(c => {
    const start = breaks.get(c.break)!;
    return c.offsets.map(o => ({ ...start, attribute: c.attribute, slot: start.address + o - 1 }));
  });
}
const fixtureProfileName = (p: FixtureParams) => p.authoredDmx
  ? `Scenographist_custom_${stableId(JSON.stringify([p.type, p.mode, p.beamAngle, p.authoredDmx.channels]))}.gdtf`
  : gdtfFileName(p.type, p.beamAngle);
const slotKey = (s: { universe: number; slot: number }) => (s.universe - 1) * 512 + s.slot;
export interface MvrOptions {
  uuid?: () => string;
  /**
   * "nested" (default): each object sits in its parent's ChildList with a
   * matrix local to that parent, as MVR intends. "flat": parent links are not
   * written, so every fixture, position and group sits at the layer root with
   * its world matrix, and each FocusPoint is a sibling of its fixture. Poses,
   * UUIDs and patch are the same. For receivers that do not compose nested
   * GroupObject transforms or resolve FocusPoints across ChildLists, such as
   * BlenderDMX 2.3.2 (docs/receiving-tools.md).
   */
  hierarchy?: MvrHierarchy;
}
export const MVR_HIERARCHIES = ["nested", "flat"] as const;
export type MvrHierarchy = (typeof MVR_HIERARCHIES)[number];
/**
 * The scene a flat rig is written from: the same world-space objects with no
 * parent links. Studio stores world transforms (parentId only organises), so
 * every pose is unchanged.
 */
export function flatRigScene(scene: Scene): Scene {
  return { ...scene, objects: scene.objects.map((o) => (o.parentId === null ? o : { ...o, parentId: null })) };
}
/** Equipment that stands in the rig as a box. Cables have no body, and people are not rig. */
const rigEquipment = (o: SceneObject) => o.visible && isTypedEquipment(o.kind) && o.kind !== "cable" && o.kind !== "standing_area";
const boxName = ({ width, height, depth }: SceneObject["size"]) => `scenographist-box-${[width, height, depth].map((v) => Number((v * 1000).toFixed(3))).join("x")}.glb`;
export class MvrValidationError extends Error {}

export interface PatchProblem {
  /** The fixture the problem is shown on. */
  id: string;
  field: "channel" | "address";
  message: string;
}
/**
 * Patch problems per fixture, before export: the same channel and address
 * rules inspectRig enforces (duplicate channel, a footprint past address 512,
 * overlapping DMX addresses), reported on every fixture involved and naming
 * the other one. A rig with none of these passes those inspectRig checks.
 */
export function patchProblems(objects: SceneObject[]): PatchProblem[] {
  const rig = objects
    .filter((o) => o.kind === "fixture" && o.visible)
    .flatMap((o) => {
      const parsed = fixtureParamsSchema.safeParse(o.params);
      if (!parsed.success) return [];
      const p = parsed.data;
      const slots = occupiedPatch(p);
      return [{ o, p, slots, keys: new Set(slots.map(slotKey)) }];
    });
  const out: PatchProblem[] = [];
  for (const a of rig) {
    for (const b of rig) {
      if (a === b) continue;
      if (a.p.channel === b.p.channel)
        out.push({ id: a.o.id, field: "channel", message: `Channel ${a.p.channel} is also used by ${b.o.name}` });
    }
    if (a.slots.some(s => s.slot > 512))
      out.push({ id: a.o.id, field: "address", message: "The fixture footprint runs past address 512" });
    if (a.slots.length !== a.keys.size)
      out.push({ id: a.o.id, field: "address", message: "The fixture breaks overlap each other" });
    for (const b of rig) {
      if (a === b) continue;
      const overlap = b.slots.find(s => s.slot <= 512 && a.keys.has(slotKey(s)));
      if (overlap)
        out.push({ id: a.o.id, field: "address", message: `Overlaps ${b.o.name} at DMX ${overlap.universe}.${String(overlap.slot).padStart(3, "0")}` });
    }
  }
  return out;
}

/** Fail before producing an ambiguous patch or malformed XML archive. */
export function inspectRig(scene: Scene) {
  const objects = new Map<string, SceneObject>();
  const xmlText = (value: string) => {
    for (const char of Array.from(value)) {
      const c = char.codePointAt(0)!;
      if (!(c === 9 || c === 10 || c === 13 || (c >= 32 && c <= 0xD7FF) || (c >= 0xE000 && c <= 0xFFFD) || (c >= 0x10000 && c <= 0x10FFFF))) throw new MvrValidationError("MVR text contains invalid XML characters");
    }
  };
  xmlText(scene.title); xmlText(scene.id);
  for (const object of scene.objects) {
    if (objects.has(object.id)) throw new MvrValidationError(`MVR duplicate object id: ${object.id}`);
    objects.set(object.id, object);
  }
  const fixtures = scene.objects.filter((o) => o.kind === "fixture" && o.visible);
  const needed = new Set<string>(), parents = new Map<string, string | null>();
  const channels = new Set<number>(), addresses = new Set<number>();
  function include(id: string, visiting = new Set<string>()) {
    if (visiting.has(id)) throw new MvrValidationError(`MVR hierarchy cycle: ${id}`);
    if (needed.has(id)) return;
    const object = objects.get(id);
    if (!object) throw new MvrValidationError(`MVR missing parent: ${id}`);
    xmlText(object.name); xmlText(object.id); xmlText(object.kind); xmlText(object.provenance);
    if (object.kind === "lighting_position") {
      const parsed = lightingPositionParamsSchema.safeParse(object.params);
      if (!parsed.success) throw new MvrValidationError(`MVR invalid lighting position: ${id}`);
      xmlText(parsed.data.label);
    }
    if (![...Object.values(object.position).map((v) => v * 1000), ...Object.values(object.rotation).map((v) => v * Math.PI / 180)].every(Number.isFinite)) throw new MvrValidationError(`MVR non-finite transform: ${id}`);
    const parent = object.parentId;
    visiting.add(id);
    if (parent) include(parent, visiting);
    visiting.delete(id);
    parents.set(id, parent); needed.add(id);
  }
  for (const f of fixtures) {
    const parsed = fixtureParamsSchema.safeParse(f.params);
    if (!parsed.success) throw new MvrValidationError(`MVR invalid fixture definition: ${f.id}`);
    const p = parsed.data;
    xmlText(p.mode); xmlText(p.purpose);
    include(f.id);
    if (!(["x", "y", "z"] as const).every((axis) => Number.isFinite((p.focus[axis] - f.position[axis]) * 1000))) throw new MvrValidationError(`MVR non-finite focus: ${f.id}`);
    if (p.positionId) {
      const bar = objects.get(p.positionId);
      if (!bar || bar.kind !== "lighting_position" || !lightingPositionParamsSchema.safeParse(bar.params).success) throw new MvrValidationError(`MVR invalid lighting position: ${f.id}`);
      xmlText((bar.params as LightingPositionParams).label);
      include(bar.id);
    }
    if (channels.has(p.channel)) throw new MvrValidationError(`MVR duplicate fixture channel: ${p.channel}`);
    channels.add(p.channel);
    const slots = occupiedPatch(p);
    if (slots.some(s => s.slot > 512)) throw new MvrValidationError(`MVR fixture crosses a DMX universe: ${f.id}`);
    for (const slot of slots) {
      const address = slotKey(slot);
      if (addresses.has(address)) throw new MvrValidationError(`MVR overlapping DMX patch: ${f.id}`);
      addresses.add(address);
    }
  }
  if (fixtures.length) for (const o of scene.objects) if (rigEquipment(o)) include(o.id);
  // Finite world positions may still overflow when separated and rotated into
  // a parent's frame, then converted to millimetres. Reject that local result.
  for (const key of Array.from(needed)) {
    const parent = parents.get(key);
    if (!mvrTransform(objects.get(key)!, parent ? objects.get(parent) : undefined).flat().every(Number.isFinite))
      throw new MvrValidationError(`MVR non-finite local transform: ${key}`);
  }
  return { objects, fixtures, needed, parents };
}
export function mvrWarnings(scene: Scene) {
  const fixtures = scene.objects.filter((o) => o.kind === "fixture" && o.visible);
  if (!fixtures.length) return [];
  return [
    "MVR uses generic visual-only GDTF bodies and synthetic dimmer/pan/tilt modes, not manufacturer-verified profiles or hardware patch definitions.",
    "MVR preserves mounting rotation and a separate focus target; importer focus/fixture replacement behaviour needs application verification.",
    "MVR rig export omits scenery, truss geometry, photometric calibration, cues, protocols and rigging certification. Source provenance in UserData may be discarded by other applications.",
    ...(scene.objects.some(rigEquipment) ? ["Other equipment is written as plain boxes at its real size and place. Its type and settings are Scenographist UserData only."] : []),
    ...(scene.objects.some((o) => o.kind === "fixture" && !o.visible) ? ["Hidden fixtures are omitted from the MVR rig."] : []),
  ];
}
export function generalSceneDescription(scene: Scene, uuid?: () => string) {
  const { objects, fixtures, needed, parents } = inspectRig(scene);
  const id = (key: string) => uuid ? assigned.get(key) ?? (assigned.set(key, uuid()), assigned.get(key)!) : stableId(`${scene.id}/${key}`);
  const assigned = new Map<string, string>();
  const bars = Array.from(needed).map((k) => objects.get(k)!).filter((o) => o.kind === "lighting_position");
  const positions = bars.map((b) => `<Position name="${esc((b.params as LightingPositionParams).label)}" uuid="${id(`position/${b.id}`)}"/>`).join("\n");
  const focus = fixtures.map((f) => `<FocusPoint name="${esc(f.name)} focus" uuid="${id(`focus/${f.id}`)}"><Matrix>${mvrMatrix({ position: (f.params as FixtureParams).focus, rotation: zero })}</Matrix><Geometries/></FocusPoint>`).join("\n");
  const exported = new Set(fixtures.map((f) => f.id));
  const render = (o: SceneObject): string => {
    const parent = parents.get(o.id);
    const children = Array.from(needed).map((key) => objects.get(key)!).filter((child) => parents.get(child.id) === o.id).map(render).join("\n");
    const transform = `<Matrix>${mvrMatrix(o, parent ? objects.get(parent) : undefined)}</Matrix>`;
    const childList = children ? `<ChildList>${children}</ChildList>` : "";
    // MVR prose permits omission; the published XSD requires ChildList. An
    // explicit empty list preserves reference-only positions in both contracts.
    if (rigEquipment(o)) return `<SceneObject name="${esc(o.name)}" uuid="${id(`object/${o.id}`)}">${transform}<Geometries><Geometry3D fileName="${boxName(o.size)}"/></Geometries>${childList}</SceneObject>`;
    if (!exported.has(o.id)) return `<GroupObject name="${esc(o.name)}" uuid="${id(`object/${o.id}`)}">${transform}${childList || '<ChildList/>'}</GroupObject>`;
    const p = o.params as FixtureParams;
    const alignment = beamAlignment(o, p.positionId ? objects.get(p.positionId) : undefined);
    return `<Fixture name="${esc(o.name)}" uuid="${id(`object/${o.id}`)}">
      ${transform}<GDTFSpec>${fixtureProfileName(p)}</GDTFSpec><GDTFMode>${esc(p.mode)}</GDTFMode>
      <Focus>${id(`focus/${o.id}`)}</Focus>${p.positionId ? `<Position>${id(`position/${p.positionId}`)}</Position>` : ""}
      <Function>${esc(p.purpose)}</Function><FixtureID>${p.channel}</FixtureID><FixtureIDNumeric>${p.channel}</FixtureIDNumeric><UnitNumber>${p.channel}</UnitNumber>
      <Addresses>${addressesFor(p).map(b => `<Address break="${b.break - 1}">${absoluteAddress(b)}</Address>`).join("")}</Addresses><Alignments><Alignment geometry="Beam" direction="${alignment.direction.join(",")}" up="${alignment.up.join(",")}"/></Alignments><Color>${hexToCie(p.colour)}</Color><CustomId>0</CustomId>${childList}
    </Fixture>`;
  };
  const roots = Array.from(needed).map((key) => objects.get(key)!).filter((o) => !parents.get(o.id));
  const mark = provenanceMark(Array.from(needed).map((key) => objects.get(key)!));
  return `<?xml version="1.0" encoding="UTF-8"?>
<GeneralSceneDescription verMajor="1" verMinor="6" provider="Scenographist" providerVersion="1.1">
  <UserData><Data provider="Scenographist" ver="1.1"><Scene id="${esc(scene.id)}" provenance="visual only" sourceProvenance="${mark}"/>
    ${Array.from(needed).map((key) => { const o = objects.get(key)!; return `<SourceObject uuid="${id(`object/${key}`)}" id="${esc(key)}" kind="${esc(o.kind)}" provenance="${esc(o.provenance)}"${equipmentText(o) ? ` equipment="${esc(equipmentText(o)!)}"` : ""}/>`; }).join("\n")}
    ${fixtures.filter((f) => typeInfo[(f.params as FixtureParams).type].moving).map((f) => {
      const p = f.params as FixtureParams, bar = p.positionId ? objects.get(p.positionId) : undefined;
      const aim = panTilt(f.position, p.focus, bar?.rotation.y ?? f.rotation.y);
      return `<Aim object="${id(`object/${f.id}`)}" pan="${aim.pan}" tilt="${aim.tilt}" reference="yaw-only, informational, not DMX"/>`;
    }).join("\n")}
    ${mvrWarnings(scene).map((warning) => `<Warning>${esc(warning)}</Warning>`).join("\n")}
  </Data></UserData>
  <Scene><AUXData>${positions}</AUXData><Layers><Layer name="${esc(scene.title)} rig" uuid="${id("layer")}"><ChildList>${focus}\n${roots.map(render).join("\n")}</ChildList></Layer></Layers></Scene>
</GeneralSceneDescription>\n`;
}
/** Generic profiles are separated by type AND beam angle; one fixture must not
 * silently change another's optical description. Fixture transforms/UUIDs are
 * source identities; GDTF identities describe the generated profile content. */
export function rigMvr(scene: Scene, options: MvrOptions = {}) {
  if (options.hierarchy === "flat") {
    // Reject what a nested export would reject (missing parents, cycles)
    // before the links are dropped.
    inspectRig(scene);
    scene = flatRigScene(scene);
  }
  const { fixtures } = inspectRig(scene);
  const files: Record<string, Uint8Array> = { "GeneralSceneDescription.xml": strToU8(generalSceneDescription(scene, options.uuid)) };
  for (const f of fixtures) {
    const p = f.params as FixtureParams, name = fixtureProfileName(p);
    if (files[name]) continue;
    const modes = Array.from(new Set(fixtures.filter((o) => fixtureProfileName(o.params as FixtureParams) === name).map((o) => (o.params as FixtureParams).mode))).sort();
    files[name] = gdtfFile(p.type, modes, p.beamAngle, stableId(`${name}/${JSON.stringify(modes)}`), p.authoredDmx);
  }
  for (const o of scene.objects) if (rigEquipment(o)) files[boxName(o.size)] ??= boxGlb(o.size);
  return zipSync(files, { level: 6, mtime: ARCHIVE_DATE });
}
/** "{u}{v}{w}{o}" → four triples, or null. */
export function parseMatrix(text: string) {
  const groups = Array.from(text.matchAll(/\{([^}]*)\}/g)).map((g) => g[1].split(",").map(Number));
  return groups.length === 4 && groups.every((g) => g.length === 3 && g.every(Number.isFinite)) ? (groups as V3[]) : null;
}
/** Per-address schedule for matching the fixture drawing with the in-archive definition. */
export function mvrPatchCsv(scene: Scene) {
  const { fixtures } = inspectRig(scene);
  return csv(["Fixture ID", "Label", "Mode", "GDTF", "Channel", "Break", "Attribute", "Universe", "Occupied address", "Provenance"],
    fixtures.flatMap(f => {
      const p = f.params as FixtureParams;
      return occupiedPatch(p).map(slot => [f.id, f.name, p.mode, fixtureProfileName(p), p.channel, slot.break, slot.attribute,
        slot.universe, slot.slot, f.provenance]);
    }));
}
/** Read an MVR back: fixture count, channels and addresses, and GDTF files. */
export function readMvr(data: Uint8Array) {
  const files = unzipSync(data);
  const xml = strFromU8(files["GeneralSceneDescription.xml"]);
  const fixtures = Array.from(xml.matchAll(/<Fixture name="([^"]*)"[\s\S]*?<\/Fixture>/g)).map((m) => ({
    name: m[1],
    channel: Number(/<FixtureIDNumeric>(\d+)</.exec(m[0])?.[1]),
    address: Number(/<Address break="0">(\d+)</.exec(m[0])?.[1]),
    gdtf: /<GDTFSpec>([^<]+)</.exec(m[0])?.[1] ?? "",
    mode: /<GDTFMode>([^<]+)</.exec(m[0])?.[1] ?? "",
    matrix: parseMatrix(/<Matrix>([^<]+)</.exec(m[0])?.[1] ?? ""),
    alignment: /<Alignment[^>]+direction="([^"]+)"/.exec(m[0])?.[1].split(",").map(Number) ?? null,
  }));
  const plain = (s: string) => s.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const source = new Map(Array.from(xml.matchAll(/<SourceObject uuid="([^"]*)" id="([^"]*)"[^>]*? equipment="([^"]*)"\/>/g)).map((m) => [m[1], { id: plain(m[2]), record: readEquipment(plain(m[3])) }]));
  const equipment = Array.from(xml.matchAll(/<SceneObject name="([^"]*)" uuid="([^"]*)"><Matrix>([^<]+)<\/Matrix><Geometries><Geometry3D fileName="([^"]*)"/g)).map((m) => ({
    name: plain(m[1]), id: source.get(m[2])?.id ?? "", record: source.get(m[2])?.record ?? null, matrix: parseMatrix(m[3]), body: files[m[4]] ? m[4] : null,
  }));
  return { xml, fixtures, equipment, files: Object.keys(files) };
}
