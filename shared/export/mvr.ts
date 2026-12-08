// MVR with GDTF fixture profiles for the stage lens (#16).
//
// Format, checked against the mvrdevelopment spec repository (MVR 1.6,
// DIN SPEC 15801; GDTF 1.2) on 4 December 2026:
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
// types; no third-party profile is redistributed. Opening the result in
// Vectorworks Spotlight or Lightwright has not been tested here.
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import type { Scene, SceneObject } from "../scene";
import type { FixtureParams, LightingPositionParams } from "../lens/stage/schema";
import { absoluteAddress, fixtureOnBar } from "../lens/stage/sightlines";
import { provenanceMark } from "./drawing";

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const n = (v: number) => (Math.round(v * 1000) / 1000).toFixed(3);
/** Scene metres, Y up → MVR millimetres, Z up. */
const mvrPoint = (p: { x: number; y: number; z: number }) => [p.x * 1000, -p.z * 1000, p.y * 1000];
type V3 = [number, number, number];
const IDENTITY: [V3, V3, V3] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
const f6 = (v: number) => (Math.abs(v) < 5e-7 ? 0 : v).toFixed(6);
const matrix = (p: { x: number; y: number; z: number }, basis: [V3, V3, V3] = IDENTITY) => {
  const [x, y, z] = mvrPoint(p);
  return `${basis.map((a) => `{${a.map(f6).join(",")}}`).join("")}{${n(x)},${n(y)},${n(z)}}`;
};
const norm = (v: V3): V3 => {
  const l = Math.hypot(...v);
  return l > 1e-9 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 0];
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
  if (!Math.hypot(...u)) u = norm(cross([0, 1, 0], w));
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
export const gdtfFileName = (type: FixtureParams["type"]) =>
  `Scenographist@${typeInfo[type].name.replace(/ /g, "_")}.gdtf`;
function channel(attribute: string, offset: number, geometry: string) {
  return `        <DMXChannel DMXBreak="1" Offset="${offset}" Highlight="None" Geometry="${geometry}" InitialFunction="${geometry}_${attribute}.${attribute}.${attribute}">
          <LogicalChannel Attribute="${attribute}" Snap="No" Master="None" MibFade="0" DMXChangeTimeLimit="0">
            <ChannelFunction Name="${attribute}" Attribute="${attribute}" OriginalAttribute="" DMXFrom="0/1" Default="0/1" PhysicalFrom="0" PhysicalTo="1" RealFade="0" RealAcceleration="0"/>
          </LogicalChannel>
        </DMXChannel>`;
}
/** Channels per mode: dimmer for conventional units; dimmer, pan, tilt for a moving head. */
export function modeChannels(type: FixtureParams["type"]) {
  return typeInfo[type].moving ? ["Dimmer", "Pan", "Tilt"] : ["Dimmer"];
}
export function gdtfDescription(type: FixtureParams["type"], modes: string[], beamAngle: number, id: string) {
  const info = typeInfo[type];
  const attrs = modeChannels(type);
  const geometry = info.moving
    ? `<Geometry Name="Body" Model="Body"><Axis Name="Yoke" Model="Body"><Axis Name="Head" Model="Body"><Beam Name="Beam" Model="Body" BeamType="${info.beamType}" BeamAngle="${beamAngle}" FieldAngle="${beamAngle}" LampType="LED"/></Axis></Axis></Geometry>`
    : `<Geometry Name="Body" Model="Body"><Beam Name="Beam" Model="Body" BeamType="${info.beamType}" BeamAngle="${beamAngle}" FieldAngle="${beamAngle}" LampType="Discharge"/></Geometry>`;
  const featureGroups = info.moving
    ? `<FeatureGroup Name="Dimmer" Pretty="Dimmer"><Feature Name="Dimmer"/></FeatureGroup><FeatureGroup Name="Position" Pretty="Position"><Feature Name="PanTilt"/></FeatureGroup>`
    : `<FeatureGroup Name="Dimmer" Pretty="Dimmer"><Feature Name="Dimmer"/></FeatureGroup>`;
  const attributes = [
    `<Attribute Name="Dimmer" Pretty="Dim" Feature="Dimmer.Dimmer" PhysicalUnit="LuminousIntensity"/>`,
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
${attrs.map((a, i) => channel(a, i + 1, geometryFor(a))).join("\n")}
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
export function gdtfFile(type: FixtureParams["type"], modes: string[], beamAngle: number, id: string) {
  return zipSync({ "description.xml": strToU8(gdtfDescription(type, modes, beamAngle, id)) });
}
export interface MvrOptions {
  uuid?: () => string;
}
export function generalSceneDescription(scene: Scene, uuid: () => string) {
  const fixtures = scene.objects.filter((o) => o.kind === "fixture");
  const bars = new Map(scene.objects.filter((o) => o.kind === "lighting_position").map((o) => [o.id, o]));
  const positionIds = new Map(Array.from(bars.keys()).map((id) => [id, uuid()]));
  const mark = provenanceMark(scene.objects.filter((o) => o.visible));
  const positions = Array.from(bars.values())
    .map((b) => `      <Position name="${esc((b.params as LightingPositionParams).label)}" uuid="${positionIds.get(b.id)}"/>`)
    .join("\n");
  const fixtureXml = (f: SceneObject) => {
    const p = f.params as FixtureParams;
    const bar = p.positionId ? bars.get(p.positionId) : undefined;
    const at = bar ? fixtureOnBar(bar, p.offset) : f.position;
    const yaw = bar ? bar.rotation.y : f.rotation.y;
    // A conventional unit is focused by turning its body, so its matrix aims
    // it; a moving head hangs straight and reaches its focus by pan and tilt.
    const moving = typeInfo[p.type].moving;
    const basis = moving ? hangBasis(yaw) : aimBasis(at, p.focus, yaw);
    const aim = moving ? panTilt(at, p.focus, yaw) : null;
    const focus = uuid();
    return {
      focus: `        <FocusPoint name="${esc(f.name)} focus" uuid="${focus}"><Matrix>${matrix(p.focus)}</Matrix></FocusPoint>`,
      fixture: `        <Fixture name="${esc(f.name)}" uuid="${uuid()}">
          <Matrix>${matrix(at, basis)}</Matrix>
          <GDTFSpec>${gdtfFileName(p.type)}</GDTFSpec>
          <GDTFMode>${esc(p.mode)}</GDTFMode>
          <Focus>${focus}</Focus>${bar ? `\n          <Position>${positionIds.get(bar.id)}</Position>` : ""}
          <Function>${esc(p.purpose)}</Function>
          <FixtureID>${p.channel}</FixtureID>
          <FixtureIDNumeric>${p.channel}</FixtureIDNumeric>
          <UnitNumber>0</UnitNumber>
          <Addresses>
            <Address break="0">${absoluteAddress(p)}</Address>
          </Addresses>
          <Color>${hexToCie(p.colour)}</Color>
          <CustomId>0</CustomId>${aim ? `
          <UserData><Data provider="Scenographist" ver="1.0"><Aim pan="${aim.pan}" tilt="${aim.tilt}"/></Data></UserData>` : ""}
        </Fixture>`,
    };
  };
  const parts = fixtures.map(fixtureXml);
  return `<?xml version="1.0" encoding="UTF-8"?>
<GeneralSceneDescription verMajor="1" verMinor="6" provider="Scenographist" providerVersion="1.0">
  <UserData>
    <Data provider="Scenographist" ver="1.0"><Scene id="${esc(scene.id)}" provenance="${mark}"/></Data>
  </UserData>
  <Scene>
    <AUXData>
${positions}
    </AUXData>
    <Layers>
      <Layer name="${esc(scene.title)} rig" uuid="${uuid()}">
        <ChildList>
${parts.map((p) => p.focus).join("\n")}
${parts.map((p) => p.fixture).join("\n")}
        </ChildList>
      </Layer>
    </Layers>
  </Scene>
</GeneralSceneDescription>
`;
}
/** The rig as an MVR archive with one generic GDTF profile per fixture type used. */
export function rigMvr(scene: Scene, options: MvrOptions = {}) {
  const uuid = options.uuid ?? (() => crypto.randomUUID().toUpperCase());
  const fixtures = scene.objects.filter((o) => o.kind === "fixture").map((o) => o.params as FixtureParams);
  const files: Record<string, Uint8Array> = {
    "GeneralSceneDescription.xml": strToU8(generalSceneDescription(scene, uuid)),
  };
  for (const type of Array.from(new Set(fixtures.map((f) => f.type)))) {
    const ofType = fixtures.filter((f) => f.type === type);
    const modes = Array.from(new Set(ofType.map((f) => f.mode)));
    const beam = ofType[0].beamAngle;
    files[gdtfFileName(type)] = gdtfFile(type, modes, beam, uuid());
  }
  return zipSync(files, { level: 6 });
}
/** "{u}{v}{w}{o}" → four triples, or null. */
export function parseMatrix(text: string) {
  const groups = Array.from(text.matchAll(/\{([^}]*)\}/g)).map((g) => g[1].split(",").map(Number));
  return groups.length === 4 && groups.every((g) => g.length === 3 && g.every(Number.isFinite)) ? (groups as V3[]) : null;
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
  }));
  return { xml, fixtures, files: Object.keys(files) };
}
