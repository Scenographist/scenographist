/**
 * Cross-format geometry conformance (SCENO-INT-40, #620).
 *
 * Exports one asymmetric scene as GLB, USD, DXF, IFC and MVR, reads each file
 * back with the small readers in format-readers.ts, and compares every object
 * with corners computed here from the scene. So units, axes, rotation order,
 * placement and membership must agree across formats, not only within one.
 *
 *   node --import tsx scripts/intelligence/format-conformance.ts [--tested-sha <40-hex> --out receipt.json]
 */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { arch, platform } from "node:os";
import { pathToFileURL } from "node:url";
import { strToU8 } from "fflate";
import type { Scene, SceneObject } from "../../shared/scene";
import { measurement, receiptOutcome } from "./export-receipts.mjs";
import { readDxf, readGlb, readIfc, readMvrFrames, readUsda, type P3, type Solid } from "./format-readers";
import { rigMvr, writeDxf, writeIfc, writeLayoutGlb, writeLayoutUsda } from "./format-writers.mjs";
import { assertValidRecord } from "./schemas.mjs";

export const FORMATS = ["dxf", "glb", "ifc", "mvr", "usd"] as const;
export type Format = (typeof FORMATS)[number];
export type Files = Record<Format, Uint8Array>;
const PATHS: Record<Format, string> = { dxf: "scene.dxf", glb: "layout.glb", ifc: "scene.ifc", mvr: "rig.mvr", usd: "layout.usda" };
const CHECK = "export.cross-format-geometry";
/** A tenth of a millimetre: above the formats' rounding, far below any unit or axis mistake. */
export const TOLERANCE_M = 1e-4;

const object = (id: string, position: P3, [width, height, depth]: P3, [x, y, z]: P3, over: Partial<SceneObject> = {}): SceneObject => ({
  id, parentId: null, name: id, group: "set", role: "", kind: "box", params: {},
  position: { x: position[0], y: position[1], z: position[2] }, size: { width, height, depth }, rotation: { x, y, z },
  status: "blockout", provenance: "exact", asset: null, material: null, notes: null, visible: true, locked: false, ...over,
});
const lamp = (id: string, channel: number, position: P3, rotation: P3) => object(id, position, [0.3, 0.4, 0.25], rotation, {
  group: "lights", kind: "fixture", parentId: "bar",
  params: { type: "profile", mode: "1ch", channel, universe: 1, address: channel * 10, colour: "#ffcc88", purpose: "Front light", positionId: "bar", offset: channel, focus: { x: 1, y: 0, z: 1.5 }, beamAngle: 26 },
});

/** No object is centred on an axis, and no box has two equal sides, so a swap or sign error always moves something. */
export const SCENE: Scene = {
  id: "conformance-scene", projectId: "conformance-project", title: "Conformance", discipline: "stage",
  bounds: { width: 20, depth: 14, height: 10 }, revision: 1, settings: {},
  objects: [
    object("deck", [1.25, 0.2, -0.75], [8, 0.4, 5], [0, 0, 0]),
    object("ramp", [-3.1, 1.3, 2.2], [2, 0.15, 1.1], [20, 35, -50], { parentId: "deck" }),
    object("panel", [4.4, 2.6, -3.7], [1.7, 3.2, 0.12], [-75, 110, 15], { parentId: "ramp", provenance: "visual only" }),
    object("hidden", [9, 9, 9], [1, 2, 3], [0, 0, 0], { visible: false }),
    object("bar", [-1.5, 7, -2.25], [10, 0.1, 0.2], [0, 15, 0], { group: "lights", kind: "lighting_position", params: { type: "bar", label: "LX1", length: 10, height: 7 } }),
    lamp("lamp-1", 1, [-0.5, 6.7, -2.5], [0, 15, 0]),
    lamp("lamp-2", 2, [0.6, 6.65, -2.8], [25, 40, 10]),
  ],
} as Scene;

/** Turn a vector about one axis with a unit quaternion. */
function turn(axis: 0 | 1 | 2, degrees: number, v: P3): P3 {
  const half = (degrees * Math.PI) / 360, w = Math.cos(half), q: P3 = [0, 0, 0];
  q[axis] = Math.sin(half);
  const cross = (a: P3, b: P3): P3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const t = cross(q, v).map((x) => 2 * x) as P3, u = cross(q, t);
  return [0, 1, 2].map((i) => v[i] + w * t[i] + u[i]) as P3;
}
/** The scene convention: metres, Y up, turned about X, then Y, then Z, about the box centre. */
export function place(o: SceneObject, v: P3): P3 {
  const r = turn(2, o.rotation.z, turn(1, o.rotation.y, turn(0, o.rotation.x, v)));
  return [r[0] + o.position.x, r[1] + o.position.y, r[2] + o.position.z];
}
export function expectedCorners(o: SceneObject): P3[] {
  const { width: w, height: h, depth: d } = o.size;
  return [-w / 2, w / 2].flatMap((x) => [-h / 2, h / 2].flatMap((y) => [-d / 2, d / 2].map((z) => place(o, [x, y, z]))));
}
/** An object's origin and the points one metre along its own axes. */
const frame = (o: SceneObject): P3[] => ([[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]] as P3[]).map((v) => place(o, v));

const distance = (a: P3, b: P3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
/** The largest distance from a point of either set to the nearest point of the other. */
function setDeviation(a: P3[], b: P3[]) {
  const far = (from: P3[], to: P3[]) => Math.max(...from.map((p) => Math.min(...to.map((q) => distance(p, q)))));
  return a.length === b.length ? Math.max(far(a, b), far(b, a)) : Infinity;
}

export interface FormatResult { format: Format; expected: number; found: number; missing: string[]; unexpected: string[]; maxDeviation: number | null; error: string | null }

/** What each format is meant to contain. USD puts fixtures in its lights layer; MVR carries the rig only. */
function members(scene: Scene, format: Format) {
  const visible = scene.objects.filter((o) => o.visible);
  if (format === "usd") return visible.filter((o) => o.kind !== "fixture");
  if (format === "mvr") return visible.filter((o) => o.kind === "fixture" || o.kind === "lighting_position");
  return visible;
}

function compare(format: Format, wanted: { id: string; points: P3[] }[], found: { id: string | null; points: P3[] }[], ordered: boolean): FormatResult {
  const rest = [...found], missing: string[] = [];
  let worst = 0, compared = 0;
  for (const want of wanted) {
    let at = rest.findIndex((f) => f.id === want.id);
    if (at < 0 && !ordered) {
      // DXF faces carry no object id, so take the closest box.
      const each = rest.map((f) => setDeviation(want.points, f.points));
      at = each.indexOf(Math.min(...each));
    }
    if (at < 0) { missing.push(want.id); continue; }
    const [match] = rest.splice(at, 1);
    // Axis points must agree one to one; corners are a set.
    worst = Math.max(worst, format === "mvr" ? Math.max(...want.points.map((p, i) => distance(p, match.points[i]))) : setDeviation(want.points, match.points));
    compared++;
  }
  return { format, expected: wanted.length, found: found.length, missing, unexpected: rest.map((f) => f.id ?? "unnamed"), maxDeviation: compared ? worst : null, error: null };
}

export const exportFiles = (scene: Scene = SCENE): Files => ({
  dxf: strToU8(writeDxf(scene)), glb: writeLayoutGlb(scene), ifc: strToU8(writeIfc(scene, "2026-12-22T00:00:00Z")),
  mvr: rigMvr(scene), usd: strToU8(writeLayoutUsda(scene)),
});

/** Compare the files with the scene. An unreadable file is a failed result, not an exception. */
export function checkFiles(files: Files, scene: Scene = SCENE): FormatResult[] {
  const text = (bytes: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  return FORMATS.map((format) => {
    const wanted = members(scene, format);
    try {
      if (format === "mvr") {
        const frames = readMvrFrames(files.mvr).map((f) => ({ id: f.id, points: [f.origin, ...f.axes.map((a) => [0, 1, 2].map((i) => f.origin[i] + a[i]) as P3)] }));
        return compare(format, wanted.map((o) => ({ id: o.id, points: frame(o) })), frames, true);
      }
      const solids: Solid[] = format === "glb" ? readGlb(files.glb) : format === "usd" ? readUsda(text(files.usd)) : format === "ifc" ? readIfc(text(files.ifc)) : readDxf(text(files.dxf));
      return compare(format, wanted.map((o) => ({ id: o.id, points: expectedCorners(o) })), solids.map((s) => ({ id: s.id, points: s.corners })), format !== "dxf");
    } catch (error) {
      return { format, expected: wanted.length, found: 0, missing: wanted.map((o) => o.id), unexpected: [], maxDeviation: null, error: error instanceof Error ? error.message : String(error) };
    }
  });
}

export const conforms = (r: FormatResult) => r.error === null && !r.missing.length && !r.unexpected.length && r.maxDeviation !== null && r.maxDeviation <= TOLERANCE_M;

/** One #583 domain-receipt/v1 record for the whole comparison. */
export function conformanceReceipt(files: Files, results: FormatResult[], { testedSha, measuredAt, run = null, repository = "Scenographist/scenographist" }:
  { testedSha: string; measuredAt: string; run?: { id: string; attempt: number; job: string } | null; repository?: string }) {
  const measurements = results.flatMap((r) => [
    // A file that could not be read, or matched nothing, has no deviation to state. Its counts fail the receipt.
    measurement(`${r.format}.max-deviation`, "length", "m", 0, r.maxDeviation !== null && Number.isFinite(r.maxDeviation) ? r.maxDeviation : null, TOLERANCE_M),
    measurement(`${r.format}.objects-matched`, "count", "count", r.expected, r.maxDeviation === Infinity ? 0 : r.expected - r.missing.length, 0),
    measurement(`${r.format}.objects-unexpected`, "count", "count", 0, r.unexpected.length, 0),
  ]).sort((a, b) => (a.name < b.name ? -1 : 1));
  return assertValidRecord("domain-receipt", {
    schema: "sceno.intelligence.domain-receipt/v1", repository, testedSha, run, domain: "export", check: CHECK, measuredAt,
    inputs: FORMATS.map((f) => ({ role: "asset", path: PATHS[f], size: files[f].length, sha256: createHash("sha256").update(files[f]).digest("hex") })).sort((a, b) => (a.path < b.path ? -1 : 1)),
    // Written in this repository, by the same project as the exporters. Not an outside judge.
    oracle: { name: "format-conformance", version: "1", independent: false },
    receiver: null,
    environment: { kind: "software", platform: `${platform()} ${arch()}`, backend: "node", driver: null },
    measurements, outcome: receiptOutcome(measurements),
  });
}

export function main(argv: string[]): number {
  const option = (name: string) => { const i = argv.indexOf(`--${name}`); return i < 0 ? undefined : argv[i + 1]; };
  const files = exportFiles(), results = checkFiles(files);
  for (const r of results)
    process.stdout.write(`${conforms(r) ? "ok  " : "FAIL"} ${r.format} ${r.found}/${r.expected} objects, max deviation ${r.maxDeviation === null ? "unknown" : `${(r.maxDeviation * 1000).toFixed(4)} mm`}${r.missing.length ? `, missing ${r.missing}` : ""}${r.unexpected.length ? `, unexpected ${r.unexpected}` : ""}${r.error ? `, ${r.error}` : ""}\n`);
  const out = option("out"), testedSha = option("tested-sha");
  if (out) {
    if (!testedSha) { process.stderr.write("--out needs --tested-sha\n"); return 2; }
    writeFileSync(out, JSON.stringify(conformanceReceipt(files, results, { testedSha, measuredAt: new Date().toISOString() }), null, 2) + "\n");
  }
  return results.every(conforms) ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) process.exitCode = main(process.argv.slice(2));
