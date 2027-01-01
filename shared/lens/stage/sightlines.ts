// Seats, sightlines and beam pools for the stage lens (#16). Pure maths.
import { OPEN_EQUIPMENT } from "../../equipment/kinds";
import { paramsOf } from "../../equipment/schema";
import { ledWallPoint } from "../film/optics";
import type { LedWallParams } from "../film/schema";
import type { SceneObject } from "../../scene";
import {
  add,
  boxOf,
  dot,
  normalize,
  pointInPolygon,
  rad,
  rotate,
  segmentHitsObject,
  sub,
  type Vec2,
  type Vec3,
} from "../geometry";
import type { FixtureParams, SeatingBlockParams, StageSettings } from "./schema";

export interface Seat {
  blockId: string;
  section: string;
  row: string;
  number: number;
  eye: Vec3;
  /** Floor under this person. */
  floor: number;
  standing?: true;
}
export function rowLetter(first: string, index: number) {
  let n = first.charCodeAt(0) - 65 + index,
    out = "";
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}
/** Box size a seating block occupies, so the client can keep size and params in step. */
export function seatingBlockSize(p: SeatingBlockParams) {
  return {
    width: p.seatsPerRow * p.seatSpacing,
    depth: p.rows * p.rowSpacing,
    height: Math.max(0.1, (p.rows - 1) * p.risePerRow + p.eyeHeight),
  };
}
/**
 * Every seat of a block. Row A is the row at the block's local -Z edge (the
 * edge facing the stage); seats count from local -X. Floor level is absolute.
 */
export function deriveSeats(
  block: Pick<SceneObject, "id" | "position" | "rotation" | "params">,
): Seat[] {
  const p = block.params as SeatingBlockParams,
    seats: Seat[] = [];
  for (let r = 0; r < p.rows; r++)
    for (let s = 0; s < p.seatsPerRow; s++) {
      const local = rotate(
        {
          x: -((p.seatsPerRow - 1) / 2) * p.seatSpacing + s * p.seatSpacing,
          y: 0,
          z: -((p.rows - 1) / 2) * p.rowSpacing + r * p.rowSpacing,
        },
        { x: 0, y: block.rotation.y, z: 0 },
      );
      seats.push({
        blockId: block.id,
        section: p.section,
        row: rowLetter(p.firstRow, r),
        number: p.firstSeat + s,
        eye: {
          x: block.position.x + local.x,
          y: p.floorLevel + r * p.risePerRow + p.eyeHeight,
          z: block.position.z + local.z,
        },
        floor: p.floorLevel + r * p.risePerRow,
      });
    }
  return seats;
}
/** The most people one area draws and checks. A larger crowd is drawn thinner, and says so. */
export const MOST_PEOPLE = 3000;
/** How a standing area is filled: people in rows across it, every other row shifted by half a place. */
export function standingLayout(o: Pick<SceneObject, "kind" | "params" | "size">) {
  const p = paramsOf(o, "standing_area");
  if (!p) return null;
  const { width: w, depth: d } = o.size, asked = Math.max(1, Math.round(w * d * p.density)), count = Math.min(asked, MOST_PEOPLE);
  const rows = Math.max(1, Math.min(count, Math.round(Math.sqrt((count * d) / w))));
  return { asked, count, rows };
}
export function deriveStanding(o: Pick<SceneObject, "id" | "kind" | "position" | "rotation" | "params" | "size">): Seat[] {
  const p = paramsOf(o, "standing_area"), l = standingLayout(o);
  if (!p || !l) return [];
  const floor = o.position.y - o.size.height / 2, out: Seat[] = [];
  for (let r = 0; r < l.rows; r++) {
    // Whole people, spread so the rows add up to the count.
    const n = Math.floor(((r + 1) * l.count) / l.rows) - Math.floor((r * l.count) / l.rows), gap = o.size.width / (n + 0.5);
    for (let i = 0; i < n; i++) {
      const at = rotate({ x: -o.size.width / 2 + gap * (i + (r % 2 ? 1 : 0.5)), y: 0, z: -o.size.depth / 2 + ((r + 0.5) * o.size.depth) / l.rows }, { x: 0, y: o.rotation.y, z: 0 });
      out.push({ blockId: o.id, section: p.section, row: rowLetter("A", r), number: i + 1, eye: { x: o.position.x + at.x, y: floor + p.eyeHeight, z: o.position.z + at.z }, floor, standing: true });
    }
  }
  return out;
}
export const isAudience = (o: Pick<SceneObject, "kind">) => o.kind === "seating_block" || o.kind === "standing_area";
export function allSeats(objects: SceneObject[]) {
  return objects.flatMap((o) => (o.kind === "seating_block" ? deriveSeats(o) : o.kind === "standing_area" ? deriveStanding(o) : []));
}
export const seatName = (s: Pick<Seat, "row" | "number" | "standing">) => `row ${s.row}, ${s.standing ? "person" : "seat"} ${s.number}`;
/** What a seat's view is aimed at: the middle of the acting area. */
export const stageCentre = ({ actingArea: a, targetHeight }: StageSettings): Vec3 =>
  ({ x: a.reduce((s, p) => s + p.x, 0) / a.length, y: targetHeight, z: a.reduce((s, p) => s + p.z, 0) / a.length });
/** Grid of target points inside the acting area at the target height. */
export function sampleActingArea(area: Vec2[], spacing = 1, height = 1): Vec3[] {
  const xs = area.map((p) => p.x),
    zs = area.map((p) => p.z);
  const out: Vec3[] = [];
  const minX = Math.min(...xs),
    maxX = Math.max(...xs),
    minZ = Math.min(...zs),
    maxZ = Math.max(...zs);
  const nx = Math.max(1, Math.round((maxX - minX) / spacing)),
    nz = Math.max(1, Math.round((maxZ - minZ) / spacing));
  for (let i = 0; i < nx; i++)
    for (let j = 0; j < nz; j++) {
      const p = {
        x: minX + ((i + 0.5) / nx) * (maxX - minX),
        z: minZ + ((j + 0.5) / nz) * (maxZ - minZ),
      };
      if (pointInPolygon(p, area)) out.push({ x: p.x, y: height, z: p.z });
    }
  return out;
}
const transparent = new Set<string>([...OPEN_EQUIPMENT, "seating_block", "lighting_position", "fixture", "camera"]);
const RIG = new Set(["truss", "hoist", "lighting_position", "fixture"]);
/** What can stand in the way. The rig counts only when asked for, and then as whole boxes. */
export function occluders(objects: SceneObject[], rig = false) {
  return objects.filter((o) => o.visible && (!transparent.has(o.kind) || (rig && RIG.has(o.kind))));
}

/** Objects a sightline can aim at, each with a front the audience looks at. */
export const isScreen = (o: Pick<SceneObject, "kind" | "visible">) => o.visible && (o.kind === "projection_surface" || o.kind === "led_screen" || o.kind === "led_wall");
export interface Target { at: Vec3; /** Points out of the side that shows the picture; null when both do. */ normal: Vec3 | null }
/** Points spread over a screen's picture: 8 across and 5 up, each standing for an equal share. */
export function sampleScreen(o: SceneObject, across = 8, up = 5): Target[] {
  const out: Target[] = [];
  for (let j = 0; j < up; j++) for (let i = 0; i < across; i++) {
    const u = (i + 0.5) / across, v = (j + 0.5) / up;
    if (o.kind === "led_wall") {
      const p = o.params as LedWallParams, t = (u - 0.5) * p.arc;
      out.push({ at: ledWallPoint(o, p, t, v * p.height), normal: rotate({ x: -Math.sin(rad(t)), y: 0, z: Math.cos(rad(t)) }, { x: 0, y: o.rotation.y, z: 0 }) });
    } else out.push({
      at: add(o.position, rotate({ x: (u - 0.5) * o.size.width, y: (v - 0.5) * o.size.height, z: o.size.depth / 2 }, o.rotation)),
      // A surface lit from either side shows its picture on both.
      normal: paramsOf(o, "projection_surface")?.projection === "both" ? null : rotate({ x: 0, y: 0, z: 1 }, o.rotation),
    });
  }
  return out;
}
/** A person in the way: an upright cylinder from the floor to just above the eyes. */
export const BODY_RADIUS = 0.2, ABOVE_EYE = 0.12;
const CELL = 1;
/** Tests a line against everyone else in the audience, looking only at the squares it crosses. */
export function audienceBlocker(seats: Seat[]) {
  const cells = new Map<string, number[]>(), cell = (v: number) => Math.floor(v / CELL);
  let top = -Infinity;
  seats.forEach((s, i) => {
    top = Math.max(top, s.eye.y + ABOVE_EYE);
    for (let x = cell(s.eye.x - BODY_RADIUS); x <= cell(s.eye.x + BODY_RADIUS); x++) for (let z = cell(s.eye.z - BODY_RADIUS); z <= cell(s.eye.z + BODY_RADIUS); z++) {
      const k = `${x},${z}`, list = cells.get(k);
      if (list) list.push(i); else cells.set(k, [i]);
    }
  });
  const blocks = (s: Seat, a: Vec3, d: Vec3) => {
    const px = a.x - s.eye.x, pz = a.z - s.eye.z, A = d.x * d.x + d.z * d.z, B = px * d.x + pz * d.z, C = px * px + pz * pz - BODY_RADIUS ** 2;
    let t0 = 0, t1 = 1;
    if (A < 1e-12) { if (C > 0) return false; } else {
      const q = B * B - A * C;
      if (q <= 0) return false;
      t0 = Math.max(0, (-B - Math.sqrt(q)) / A); t1 = Math.min(1, (-B + Math.sqrt(q)) / A);
      if (t0 >= t1) return false;
    }
    const y0 = a.y + d.y * t0, y1 = a.y + d.y * t1;
    return Math.min(y0, y1) < s.eye.y + ABOVE_EYE && Math.max(y0, y1) > s.floor;
  };
  return (from: number, to: Vec3) => {
    const a = seats[from].eye, d = sub(to, a);
    // Above everyone's head nothing can block, so a rising line is followed only that far.
    const end = d.y > 1e-9 ? Math.min(1, (top - a.y) / d.y) : 1, seen = new Set<number>();
    let x = cell(a.x), z = cell(a.z);
    const sx = Math.sign(d.x), sz = Math.sign(d.z), edge = (c: number, s: number) => (c + (s > 0 ? 1 : 0)) * CELL;
    for (;;) {
      for (const i of cells.get(`${x},${z}`) ?? []) if (i !== from && !seen.has(i)) { seen.add(i); if (blocks(seats[i], a, d)) return true; }
      const tx = sx ? (edge(x, sx) - a.x) / d.x : Infinity, tz = sz ? (edge(z, sz) - a.z) / d.z : Infinity;
      if (Math.min(tx, tz) > end) return false;
      if (tx <= tz) x += sx; else z += sz;
    }
  };
}
function containing(point: Vec3, objects: SceneObject[]) {
  return new Set(
    objects
      .filter((o) => {
        const b = boxOf(o);
        return (
          point.x >= b.min.x && point.x <= b.max.x &&
          point.z >= b.min.z && point.z <= b.max.z &&
          point.y >= b.min.y - 1e-6 && point.y <= b.max.y + 1e-6
        );
      })
      .map((o) => o.id),
  );
}
export interface SeatResult {
  seat: Seat;
  visible: number;
  blockers: string[];
  /** Someone in the audience is in the way of part of it. */
  people?: true;
  /** Share of the offstage wing points this seat can see (0 = fully masked). */
  wings: number;
}
export interface SightlineResult {
  seats: SeatResult[];
  fullView: number;
  /** For each set piece id, seats from which it is fully hidden. */
  lost: Record<string, number>;
  worst: { id: string; name: string; seats: number } | null;
  /** Seats that see at least one offstage wing point. */
  seeWings: number;
}
/**
 * Offstage points either side of the acting area, at several distances,
 * depths and heights: what masking legs are meant to hide from the audience.
 */
export function sampleWings(area: Vec2[], offsets = [1, 2.5], heights = [1, 2.5]): Vec3[] {
  const xs = area.map((p) => p.x),
    zs = area.map((p) => p.z);
  const minX = Math.min(...xs),
    maxX = Math.max(...xs),
    minZ = Math.min(...zs),
    maxZ = Math.max(...zs);
  const out: Vec3[] = [];
  for (const side of [-1, 1])
    for (const d of offsets)
      for (const f of [1 / 6, 1 / 2, 5 / 6])
        for (const y of heights)
          out.push({ x: side < 0 ? minX - d : maxX + d, y, z: minZ + f * (maxZ - minZ) });
  return out;
}
/**
 * Cast a ray from every seat's eye to every acting-area target; an object
 * that contains the target (the platform a performer stands on) is skipped
 * for that target. Occlusion uses each object's box, so a result involving a
 * generated object is visual only.
 */
export function sightlines(
  objects: SceneObject[],
  settings: StageSettings,
  options: { spacing?: number; /** A screen to look at instead of the acting area. */ targetId?: string | null; /** Count the rig, and other people, as being in the way. */ rig?: boolean; audience?: boolean; onProgress?: (done: number, total: number) => void } = {},
): SightlineResult {
  const seats = allSeats(objects),
    blockers = occluders(objects, options.rig),
    screen = objects.find((o) => o.id === options.targetId && isScreen(o)),
    targets: Target[] = screen ? sampleScreen(screen) : sampleActingArea(settings.actingArea, options.spacing ?? 1, settings.targetHeight).map((at) => ({ at, normal: null }));
  const behindPerson = options.audience ? audienceBlocker(seats) : null;
  const skip = targets.map((t) => (screen ? new Set([screen.id]) : containing(t.at, blockers)));
  const wings = sampleWings(settings.actingArea);
  const wingSkip = wings.map((w) => containing(w, blockers));
  const pieces = blockers.filter((o) => o.group === "set" && o.kind !== "masking");
  const lost: Record<string, number> = Object.fromEntries(pieces.map((p) => [p.id, 0]));
  const results = seats.map((seat, i) => {
    let seen = 0, people: true | undefined;
    const blocked = new Set<string>();
    targets.forEach(({ at: target, normal }, t) => {
      if (normal && dot(normal, sub(seat.eye, target)) <= 0) return;
      let clear = true;
      for (const o of blockers) {
        if (skip[t].has(o.id)) continue;
        if (segmentHitsObject(seat.eye, target, o, 1e-4) !== null) {
          clear = false;
          blocked.add(o.id);
        }
      }
      if (clear && behindPerson?.(i, target)) { clear = false; people = true; }
      if (clear) seen++;
    });
    for (const piece of pieces) {
      const b = boxOf(piece);
      const top: Vec3 = { x: (b.min.x + b.max.x) / 2, y: b.max.y, z: (b.min.z + b.max.z) / 2 };
      const hidden = blockers.some(
        (o) => o.id !== piece.id && segmentHitsObject(seat.eye, top, o, 1e-4) !== null,
      );
      if (hidden) lost[piece.id]++;
    }
    const wingsSeen = wings.filter((w, k) =>
      blockers.every((o) => wingSkip[k].has(o.id) || segmentHitsObject(seat.eye, w, o, 1e-4) === null),
    ).length;
    options.onProgress?.(i + 1, seats.length);
    return {
      seat,
      visible: targets.length ? seen / targets.length : 0,
      blockers: Array.from(blocked),
      ...(people ? { people } : {}),
      wings: wings.length ? wingsSeen / wings.length : 0,
    };
  });
  const worstPiece = pieces
    .map((p) => ({ id: p.id, name: p.name, seats: lost[p.id] }))
    .sort((a, b) => b.seats - a.seats)[0];
  return {
    seats: results,
    fullView: results.length
      ? results.filter((r) => r.visible >= 1 - 1e-9).length / results.length
      : 0,
    lost,
    worst: worstPiece && worstPiece.seats > 0 ? worstPiece : null,
    seeWings: results.filter((r) => r.wings > 0).length,
  };
}
/** How many seats see into the wings, for the wings heat map. */
export function wingsLine(result: SightlineResult) {
  const n = result.seeWings;
  return n
    ? `${n} of ${result.seats.length} seat${result.seats.length === 1 ? "" : "s"} see into the wings.`
    : "No seat sees into the wings.";
}
export function summaryLine(result: SightlineResult, target = "the full acting area", who = "seats") {
  const percent = Math.round(result.fullView * 100);
  return `${percent}% of ${who} see ${target}.${
    result.worst ? ` ${result.worst.seats} ${who} lose ${result.worst.name}.` : ""
  }`;
}

/** Pool diameter on a surface square to the beam: 2 · throw · tan(angle / 2). */
export function poolDiameter(throwDistance: number, beamAngle: number) {
  return 2 * throwDistance * Math.tan(rad(beamAngle) / 2);
}
/** Outline of the beam's pool on the floor plane y = floor, sampled on the cone edge. */
export function beamPool(
  position: Vec3,
  focus: Vec3,
  beamAngle: number,
  floor = 0,
  samples = 32,
): Vec3[] {
  const axis = normalize(sub(focus, position));
  const helper = Math.abs(axis.y) > 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
  const cross = (a: Vec3, b: Vec3) => ({
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  });
  const u = normalize(cross(axis, helper)),
    v = cross(axis, u),
    t = Math.tan(rad(beamAngle) / 2);
  const out: Vec3[] = [];
  for (let i = 0; i < samples; i++) {
    const a = (i / samples) * 2 * Math.PI;
    const d = normalize({
      x: axis.x + t * (Math.cos(a) * u.x + Math.sin(a) * v.x),
      y: axis.y + t * (Math.cos(a) * u.y + Math.sin(a) * v.y),
      z: axis.z + t * (Math.cos(a) * u.z + Math.sin(a) * v.z),
    });
    if (d.y >= -1e-9) continue;
    const s = (floor - position.y) / d.y;
    if (s > 0) out.push(add(position, { x: d.x * s, y: d.y * s, z: d.z * s }));
  }
  return out;
}
/** World position of a fixture hung on a lighting position at an offset along it. */
export function fixtureOnBar(
  bar: Pick<SceneObject, "position" | "rotation" | "params">,
  offset: number,
) {
  const length = (bar.params as { length: number }).length;
  const local = rotate({ x: -length / 2 + offset, y: 0, z: 0 }, { x: 0, y: bar.rotation.y, z: 0 });
  return { x: bar.position.x + local.x, y: bar.position.y, z: bar.position.z + local.z };
}
export function formatAddress(p: Pick<FixtureParams, "universe" | "address">) {
  return `${p.universe}.${String(p.address).padStart(3, "0")}`;
}
export function absoluteAddress(p: Pick<FixtureParams, "universe" | "address">) {
  return (p.universe - 1) * 512 + p.address;
}
export interface PatchRow {
  id: string;
  channel: number;
  fixture: string;
  type: FixtureParams["type"];
  position: string;
  address: string;
  colour: string;
  purpose: string;
  provenance: SceneObject["provenance"];
}
export function patchTable(objects: SceneObject[]): PatchRow[] {
  const labels = new Map(
    objects
      .filter((o) => o.kind === "lighting_position")
      .map((o) => [o.id, (o.params as { label: string }).label]),
  );
  return objects
    .filter((o) => o.kind === "fixture")
    .map((o) => {
      const p = o.params as FixtureParams;
      return {
        id: o.id,
        channel: p.channel,
        fixture: o.name,
        type: p.type,
        position: p.positionId ? (labels.get(p.positionId) ?? "") : "",
        address: formatAddress(p),
        colour: p.colour,
        purpose: p.purpose,
        provenance: o.provenance,
      };
    })
    .sort((a, b) => a.channel - b.channel);
}
