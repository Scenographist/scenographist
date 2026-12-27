// Seats, sightlines and beam pools for the stage lens (#16). Pure maths.
import { OPEN_EQUIPMENT } from "../../equipment/kinds";
import type { SceneObject } from "../../scene";
import {
  add,
  boxOf,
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
      });
    }
  return seats;
}
export function allSeats(objects: SceneObject[]) {
  return objects.filter((o) => o.kind === "seating_block").flatMap(deriveSeats);
}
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
export function occluders(objects: SceneObject[]) {
  return objects.filter((o) => o.visible && !transparent.has(o.kind));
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
  options: { spacing?: number; onProgress?: (done: number, total: number) => void } = {},
): SightlineResult {
  const seats = allSeats(objects),
    blockers = occluders(objects),
    targets = sampleActingArea(settings.actingArea, options.spacing ?? 1, settings.targetHeight);
  const skip = targets.map((t) => containing(t, blockers));
  const wings = sampleWings(settings.actingArea);
  const wingSkip = wings.map((w) => containing(w, blockers));
  const pieces = blockers.filter((o) => o.group === "set" && o.kind !== "masking");
  const lost: Record<string, number> = Object.fromEntries(pieces.map((p) => [p.id, 0]));
  const results = seats.map((seat, i) => {
    let seen = 0;
    const blocked = new Set<string>();
    targets.forEach((target, t) => {
      let clear = true;
      for (const o of blockers) {
        if (skip[t].has(o.id)) continue;
        if (segmentHitsObject(seat.eye, target, o, 1e-4) !== null) {
          clear = false;
          blocked.add(o.id);
        }
      }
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
export function summaryLine(result: SightlineResult) {
  const percent = Math.round(result.fullView * 100);
  return `${percent}% of seats see the full acting area.${
    result.worst ? ` ${result.worst.seats} seats lose ${result.worst.name}.` : ""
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
