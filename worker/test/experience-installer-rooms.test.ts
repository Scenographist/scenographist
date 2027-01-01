/**
 * #140 / #47: is the installer's set of Experience files usable together for a
 * three-room example? The shared `museum.json` fixture (Arrival stand,
 * Experience stand, Dwell) with one route that visits the three rooms in
 * order, frozen in a take and exported through the normal pack flow.
 *
 * Checked from stored bytes, independently of the writers:
 *  - the route sheet, graphics schedule and Power/AV schedule agree on room
 *    ids and names, and on the source take;
 *  - the frozen take's files do not move when the draft changes (stops
 *    reordered, a surface renamed, a device moved to another room, a rating
 *    added, a surface added), and a second export of the take is identical;
 *  - stable ids (Stop ID, Surface ID, Device ID, Object ID) join the frozen
 *    files to the draft's, and the join shows exactly the draft's edits;
 *  - missing evidence stays missing and actionable, never measured, and the
 *    draft's later rating does not leak into the frozen schedule.
 * Synthetic fixture only: no real venue, device or receiver.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:test";
import museum from "../../tests/fixtures/experience/museum.json";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { handleQueueBatch, type QueueBody } from "../queue";
import type { PackageReadiness } from "../services/export/readiness";
import { parseCsv } from "../services/export/csv";
import { experienceOf, experienceOp, reorderExperienceStops, savedExperienceSchema, type SavedExperiencePlan } from "../../shared/lens/experience/saved";
import { GRAPHICS_HEADER, ROUTE_HEADER } from "../../shared/lens/experience/packs";
import { POWER_AV_HEADER } from "../../shared/lens/experience/power-av";
import type { Scene, SceneObjectInput } from "../../shared/scene";

const FILES = { route: "experience/visitor-route.csv", graphics: "experience/graphics-schedule.csv", av: "experience/power-av-schedule.csv" } as const;
const ROOMS = { "zone-0": "Arrival stand", "zone-1": "Experience stand", "zone-2": "Dwell" };

let user: TestUser, scene: Scene, sent: { body: QueueBody }[];
const current = async () => (await (await requestAs(user, `/api/scenes/${scene.id}`)).json()) as Scene;
async function setOps(ops: unknown[]) {
  const res = await requestAs(user, `/api/scenes/${scene.id}/ops`, json("POST", { baseRevision: scene.revision, ops }));
  expect(res.status, await res.clone().text()).toBe(200);
  scene = await current();
}
/** museum.json's plan as a saved #133 preset: one route through the three rooms, one stop per room. */
function threeRooms(): SavedExperiencePlan {
  const plan = structuredClone(museum.plan) as unknown as SavedExperiencePlan;
  plan.venue = [{ x: -10, z: -6 }, { x: 10, z: -6 }, { x: 10, z: 6 }, { x: -10, z: 6 }];
  plan.routes = plan.routes.map((r) => ({
    ...r,
    waypointIds: r.points.map((_, i) => `waypoint-${i}`),
    segmentIds: r.points.slice(1).map((_, i) => `segment-${i}`),
    zoneIds: ["zone-0", "zone-1", "zone-2"],
    stopIds: ["stop-arrival", "stop-experience", "stop-dwell"],
  }));
  return savedExperienceSchema.parse(plan);
}

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("installer-rooms@example.invalid");
  const p = await requestAs(user, "/api/projects", json("POST", { title: "Three rooms", category: "stage-design", chatType: "concept" }));
  const projectId = ((await p.json()) as { id: string }).id;
  scene = (await (await requestAs(user, `/api/projects/${projectId}/scenes`, json("POST", { title: "Museum (synthetic)", bounds: museum.scene.bounds }))).json()) as Scene;
  const objects = museum.scene.objects.map(({ provenance: _p, ...o }) => o) as unknown as SceneObjectInput[];
  await setOps(objects.map((object) => ({ type: "add", object })));
  await setOps([experienceOp(threeRooms())]);
  sent = [];
  vi.spyOn(env.GENERATION_QUEUE as unknown as Queue<QueueBody>, "sendBatch").mockImplementation(async (messages) => {
    sent.push(...([...messages] as { body: QueueBody }[]));
    return {} as QueueSendBatchResponse;
  });
});
afterEach(() => vi.restoreAllMocks());

function batch(bodies: QueueBody[]) {
  const messages = bodies.map((body, i) => ({ id: `m${i}`, timestamp: new Date(), body, attempts: 1, ack() {}, retry() {} }));
  return { queue: "scenographist-generation", messages, ackAll() {}, retryAll() {} } as unknown as MessageBatch<QueueBody>;
}
async function exportPack(options: Record<string, unknown>) {
  sent = [];
  const res = await requestAs(user, `/api/scenes/${scene.id}/exports`, json("POST", { kind: "stage", options }));
  expect(res.status).toBe(202);
  const { id } = (await res.json()) as { id: string };
  await handleQueueBatch(batch(sent.map((m) => m.body)), env);
  return id;
}
async function stored(id: string) {
  const out = {} as Record<keyof typeof FILES, Uint8Array>;
  for (const [k, path] of Object.entries(FILES) as [keyof typeof FILES, string][]) {
    const object = await env.BUCKET.get(`users/${user.id}/exports/${id}/${path}`);
    expect(object, path).not.toBeNull();
    out[k] = new Uint8Array(await object!.arrayBuffer());
  }
  return out;
}
type Row = Record<string, string>;
function rows(bytes: Uint8Array, header: string[]): Row[] {
  const [head, ...body] = parseCsv(new TextDecoder().decode(bytes));
  expect(head).toEqual(header);
  for (const r of body) expect(r).toHaveLength(header.length);
  return body.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]])));
}
const read = (files: Record<keyof typeof FILES, Uint8Array>) => ({
  route: rows(files.route, ROUTE_HEADER), graphics: rows(files.graphics, GRAPHICS_HEADER), av: rows(files.av, POWER_AV_HEADER),
});
/** Fields that differ between two rows joined by a stable id. */
function changed(a: Row[], b: Row[], key: string, ignore: string[] = ["Source"]) {
  const before = new Map(a.map((r) => [r[key], r])), after = new Map(b.map((r) => [r[key], r]));
  const out: Record<string, string[] | "added" | "removed"> = {};
  for (const [k, r] of after) {
    const old = before.get(k);
    if (!old) { out[k] = "added"; continue; }
    const fields = Object.keys(r).filter((f) => !ignore.includes(f) && r[f] !== old[f]);
    if (fields.length) out[k] = fields;
  }
  for (const k of before.keys()) if (!after.has(k)) out[k] = "removed";
  return out;
}

/** Entries of a store-only ZIP, read from its central directory (no Scenographist code). */
function unzip(zip: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let eocd = zip.length - 22;
  while (eocd >= 0 && view.getUint32(eocd, true) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error("No end of central directory: the archive is incomplete");
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const out = new Map<string, Uint8Array>();
  for (let i = 0; i < count; i++) {
    if (view.getUint32(p, true) !== 0x02014b50) throw new Error("Bad central directory entry");
    if (view.getUint16(p + 10, true) !== 0) throw new Error("Not a stored entry");
    const size = view.getUint32(p + 20, true);
    const nameLength = view.getUint16(p + 28, true), extra = view.getUint16(p + 30, true), comment = view.getUint16(p + 32, true);
    const local = view.getUint32(p + 42, true);
    const name = new TextDecoder().decode(zip.subarray(p + 46, p + 46 + nameLength));
    const dataStart = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    out.set(name, zip.slice(dataStart, dataStart + size));
    p += 46 + nameLength + extra + comment;
  }
  return out;
}

describe("three rooms: route, graphics and Power/AV schedules together (#140, #47)", () => {
  it("agree on rooms and source, hold the frozen take against a changed draft, and join to it by stable ids", async () => {
    const frozen = scene;
    const takeRes = await requestAs(user, `/api/scenes/${scene.id}/takes`, json("POST", { name: "Install pass" }));
    expect(takeRes.status).toBe(201);
    const take = (await takeRes.json()) as { id: string; number: number };
    scene = await current();
    const label = `take ${take.number} "Install pass", scene revision ${frozen.revision}`;
    const id = await exportPack({ takeId: take.id });
    const files = await stored(id);
    const p = read(files);
    const r = (await (await requestAs(user, `/api/exports/${id}/readiness`)).json()) as PackageReadiness;
    expect(r.source.take).toMatchObject({ id: take.id, number: take.number, revision: frozen.revision });
    for (const path of Object.values(FILES)) expect(r.files.find((f) => f.path === path), path).toMatchObject({ state: "ready" });

    // Route: three rooms in the saved order, stable stop ids, numbered 1..3.
    const saved = experienceOf(frozen)!.routes[0];
    expect(p.route.map((x) => [x.Stop, x["Stop ID"], x["Zone ID"], x.Zone])).toEqual([
      ["1", "stop-arrival", "zone-0", "Arrival stand"],
      ["2", "stop-experience", "zone-1", "Experience stand"],
      ["3", "stop-dwell", "zone-2", "Dwell"],
    ]);
    expect(p.route.map((x) => x["Zone ID"])).toEqual(saved.zoneIds);
    expect(p.route.map((x) => x["Stop ID"])).toEqual(saved.stopIds);

    // Every room an installer is sent to by graphics or AV is on the route, under the same name.
    const roomOf = new Map(p.route.map((x) => [x["Zone ID"], x.Zone]));
    for (const x of [...p.graphics, ...p.av]) {
      expect(roomOf.has(x["Zone ID"]), x["Zone ID"]).toBe(true);
      expect(x.Zone).toBe(roomOf.get(x["Zone ID"]));
    }
    expect(Object.fromEntries(roomOf)).toEqual(ROOMS);
    expect(p.graphics.map((x) => [x["Surface ID"], x["Object ID"], x["Zone ID"]])).toEqual([["e-graphic", "graphic", "zone-0"]]);
    expect(p.av.map((x) => [x["Device ID"], x["Object ID"], x.Kind, x["Zone ID"]])).toEqual([
      ["e-screen", "screen", "projection", "zone-1"],
      ["e-speaker", "speaker", "audio", "zone-2"],
      ["e-stand", "stand", "installation", "zone-2"],
    ]);
    // One source, the frozen take, in all three files.
    expect(new Set([...p.route, ...p.graphics, ...p.av].map((x) => x.Source))).toEqual(new Set([label]));

    // Missing evidence is missing and actionable, never measured.
    for (const x of p.av) {
      expect(x["Location evidence"]).toBe("assumed");
      expect([x["Rated power (W)"], x["Power evidence"]]).toEqual(["", "missing"]);
      expect(x["Unresolved questions"]).toContain(`Rated power (W) for ${x.Device} is unknown`);
      expect(Object.values(x)).not.toContain("measured");
    }
    const av = new Map(p.av.map((x) => [x["Device ID"], x]));
    expect([av.get("e-screen")!["Throw/range evidence"], av.get("e-screen")!["Throw/range basis"]]).toEqual(["missing", "no saved AV set-up binds this projector"]);
    expect(av.get("e-speaker")!["Unresolved questions"]).toContain("Supply the coverage angle (degrees) and maximum throw (m)");
    expect(av.get("e-stand")!["Throw/range evidence"]).toBe("not applicable");
    expect(p.route.map((x) => [x["Dwell intent (s)"], x["Dwell basis"]])).toEqual([["", "unknown"], ["", "unknown"], ["", "unknown"]]);

    // The draft moves on: stops reordered, a surface renamed, the speaker moved into the
    // Experience stand, a rating supplied for the projector, and a new surface added.
    let plan = reorderExperienceStops(experienceOf(scene)!, "route-0", ["stop-dwell", "stop-arrival", "stop-experience"]);
    plan.equipment = plan.equipment.map((e) =>
      e.id === "e-speaker" ? { ...e, zoneId: "zone-1" } : e.id === "e-screen" ? { ...e, ratedWatts: 450, powerSource: "manufacturer" as const } : e);
    await setOps([
      { type: "rename", id: "graphic", name: "Arrival graphic (rev B)" },
      { type: "move", id: "speaker", position: { x: 2, y: 0.5, z: 2 } },
      { type: "add", object: { ...museum.scene.objects[0], provenance: undefined, id: "caption", name: "Gallery caption", parentId: null, position: { x: 0, y: 1.5, z: 3.9 }, size: { width: 1, height: 0.5, depth: 0.02 } } },
    ]);
    plan = { ...plan, equipment: [...plan.equipment, { id: "e-caption", objectId: "caption", zoneId: "zone-1", kind: "graphics", ratedWatts: null, powerSource: "unknown", notes: "" }] };
    await setOps([experienceOp(plan)]);

    // The frozen package is untouched, and the take re-exports byte for byte.
    const after = await stored(id);
    for (const k of Object.keys(FILES) as (keyof typeof FILES)[]) expect(after[k], k).toEqual(files[k]);
    const again = await stored(await exportPack({ takeId: take.id }));
    for (const k of Object.keys(FILES) as (keyof typeof FILES)[]) expect(again[k], k).toEqual(files[k]);
    expect(read(again).av.find((x) => x["Device ID"] === "e-screen")!["Power evidence"]).toBe("missing");

    // The draft's export, joined to the frozen one by stable ids, shows exactly the edits.
    const d = read(await stored(await exportPack({})));
    expect(d.route.map((x) => [x.Stop, x["Stop ID"], x["Zone ID"]])).toEqual([
      ["1", "stop-dwell", "zone-2"], ["2", "stop-arrival", "zone-0"], ["3", "stop-experience", "zone-1"],
    ]);
    expect(changed(p.route, d.route, "Stop ID")).toEqual({ "stop-arrival": ["Stop"], "stop-experience": ["Stop"], "stop-dwell": ["Stop"] });
    expect(changed(p.graphics, d.graphics, "Surface ID")).toEqual({ "e-graphic": ["Surface"], "e-caption": "added" });
    expect(changed(p.av, d.av, "Device ID")).toEqual({
      "e-screen": ["Rated power (W)", "Power evidence", "Power basis", "Unresolved questions"],
      "e-speaker": ["Zone ID", "Zone", "X (m)", "Z (m)", "Grid"],
    });
    // The new rating is a manufacturer value, still not a site measurement.
    const screen = d.av.find((x) => x["Device ID"] === "e-screen")!;
    expect([screen["Rated power (W)"], screen["Power evidence"]]).toEqual(["450", "assumed"]);
    expect(new Set([...d.route, ...d.graphics, ...d.av].map((x) => x.Source))).toEqual(new Set([`live scene, revision ${scene.revision}`]));
    // Rooms still agree across the draft's files.
    const draftRooms = new Map(d.route.map((x) => [x["Zone ID"], x.Zone]));
    for (const x of [...d.graphics, ...d.av]) expect(x.Zone).toBe(draftRooms.get(x["Zone ID"]));
  });

  it("reaches the installer unchanged through the archive, each file link and readiness, in the units the packet states", async () => {
    const takeRes = await requestAs(user, `/api/scenes/${scene.id}/takes`, json("POST", { name: "Install pass" }));
    expect(takeRes.status).toBe(201);
    const take = (await takeRes.json()) as { id: string };
    const id = await exportPack({ takeId: take.id });
    const files = await stored(id);
    // Normal egress: the raw archive URL and each per-file link carry the stored bytes.
    const zipRes = await requestAs(user, `/api/exports/${id}/archive`);
    expect(zipRes.status).toBe(200);
    const zip = unzip(new Uint8Array(await zipRes.arrayBuffer()));
    for (const [k, path] of Object.entries(FILES) as [keyof typeof FILES, string][]) {
      expect(zip.get(path), path).toEqual(files[k]);
      const link = await requestAs(user, `/api/exports/${id}/files/${path}`);
      expect(link.status, path).toBe(200);
      expect(new Uint8Array(await link.arrayBuffer()), path).toEqual(files[k]);
    }
    // Readiness names the same units the headers write, per file.
    const r = (await (await requestAs(user, `/api/exports/${id}/readiness`)).json()) as PackageReadiness;
    expect(r.units.display).toBe("metric");
    const units = Object.fromEntries(r.files.map((f) => [f.path, f.units]));
    expect(units).toMatchObject({
      [FILES.route]: "metres, square metres and seconds",
      [FILES.graphics]: "metres and degrees",
      [FILES.av]: "metres and watts",
    });
    const suffixes = (header: string[]) => [...new Set(header.flatMap((h) => h.match(/\((m|m2|s|deg|W)\)$/)?.[1] ?? []))].sort();
    expect(suffixes(ROUTE_HEADER)).toEqual(["m", "m2", "s"]);
    expect(suffixes(GRAPHICS_HEADER)).toEqual(["deg", "m"]);
    expect(suffixes(POWER_AV_HEADER)).toEqual(["W", "m"]);
    // Y (m) is the box centre. Owner decision (#140): both schedules append "Bottom (m)" as their last column,
    // so every earlier column keeps its position; the Power/AV schedule still has no height column.
    expect(GRAPHICS_HEADER).toEqual(expect.arrayContaining(["Y (m)", "Height (m)"]));
    expect(GRAPHICS_HEADER.at(-1)).toBe("Bottom (m)");
    expect(POWER_AV_HEADER).toContain("Y (m)");
    expect(POWER_AV_HEADER.at(-1)).toBe("Bottom (m)");
    expect(POWER_AV_HEADER.some((h) => /height/i.test(h))).toBe(false);
    const p = read(files);
    const graphic = p.graphics.find((x) => x["Surface ID"] === "e-graphic")!;
    expect([graphic["Y (m)"], graphic["Height (m)"], graphic["Bottom (m)"]]).toEqual(["1.2", "2.4", "0"]);
    expect(Number(graphic["Y (m)"]) - Number(graphic["Height (m)"]) / 2).toBe(Number(graphic["Bottom (m)"]));
    // Floor-standing AV boxes bottom out at the floor; the value comes from the drawn box, not a site measurement.
    expect(p.av.map((x) => [x["Device ID"], x["Bottom (m)"]])).toEqual([["e-screen", "0"], ["e-speaker", "0"], ["e-stand", "0"]]);
    // Missing is blank and named missing, never 0; an inapplicable throw is labelled, not left missing.
    expect(p.av.map((x) => [x["Device ID"], x["Throw/range"], x["Throw/range min (m)"], x["Throw/range max (m)"], x["Throw/range evidence"]])).toEqual([
      ["e-screen", "Throw distance", "", "", "missing"],
      ["e-speaker", "Coverage range", "", "", "missing"],
      ["e-stand", "Not applicable", "", "", "not applicable"],
    ]);
    expect(p.av.map((x) => [x["Device ID"], x["Y (m)"], x["Rated power (W)"], x["Power evidence"]])).toEqual([
      ["e-screen", "1", "", "missing"], ["e-speaker", "0.5", "", "missing"], ["e-stand", "0.5", "", "missing"],
    ]);
  });

  it("keeps names, notes and positions per take across two takes, encoded as documented (#140, #47)", async () => {
    const NAME = 'Σκηνή — Expérience, "B" (ü/ñ; 2.0)';
    const NOTE = 'Fix at 1,2 m; "matte" finish; path C:\\gallery\\b\\ — ok';
    const FORMULA = "=HYPERLINK(\"x\")";
    const fileOf = async (id: string, path: string) => new TextDecoder().decode(new Uint8Array(await (await env.BUCKET.get(`users/${user.id}/exports/${id}/${path}`))!.arrayBuffer()));
    const takeOf = async (name: string) => {
      const before = scene;
      const res = await requestAs(user, `/api/scenes/${scene.id}/takes`, json("POST", { name }));
      expect(res.status).toBe(201);
      scene = await current();
      return { ...((await res.json()) as { id: string; number: number }), revision: before.revision };
    };
    const fixture = museum.scene.objects.find((o) => o.id === "graphic")!;

    // Take 1: two graphics with the same display label, separate stable ids; the second carries the notes.
    let plan = experienceOf(scene)!;
    await setOps([
      { type: "add", object: { ...fixture, provenance: undefined, id: "graphic-2", position: { x: -5, y: 1.2, z: -1 } } },
      { type: "add", object: { ...fixture, provenance: undefined, id: "graphic-3", name: "Formula label", position: { x: 0, y: 1.2, z: 3.9 } } },
    ]);
    plan = { ...plan, equipment: [...plan.equipment,
      { id: "e-graphic-2", objectId: "graphic-2", zoneId: "zone-0", kind: "graphics", ratedWatts: null, powerSource: "unknown", notes: NOTE },
      { id: "e-graphic-3", objectId: "graphic-3", zoneId: "zone-1", kind: "graphics", ratedWatts: null, powerSource: "unknown", notes: FORMULA },
    ] };
    await setOps([experienceOp(plan)]);
    const t1 = await takeOf("Before rename");

    // Take 2: zone-1 renamed (Greek, accents, punctuation), the first panel moved, the speaker relocated to zone-1.
    plan = experienceOf(scene)!;
    plan = { ...plan, zones: plan.zones.map((z) => (z.id === "zone-1" ? { ...z, name: NAME } : z)),
      equipment: plan.equipment.map((e) => (e.id === "e-speaker" ? { ...e, zoneId: "zone-1" } : e)) };
    await setOps([experienceOp(plan), { type: "move", id: "graphic", position: { x: -6, y: 1.2, z: -2 } }, { type: "move", id: "speaker", position: { x: 2, y: 0.5, z: 2 } }]);
    const t2 = await takeOf("After rename");

    // A live edit after take 2 changes only the live export.
    await setOps([{ type: "move", id: "speaker", position: { x: 3, y: 0.5, z: 2 } }]);
    const [p1, p2, p2again, live] = [await exportPack({ takeId: t1.id }), await exportPack({ takeId: t2.id }), await exportPack({ takeId: t2.id }), await exportPack({})];
    const [r1, r2, rLive] = [read(await stored(p1)), read(await stored(p2)), read(await stored(live))];

    // Labels: each take names itself and its own revision; the live export names the live revision.
    expect(new Set([...r1.route, ...r1.graphics, ...r1.av].map((x) => x.Source))).toEqual(new Set([`take ${t1.number} "Before rename", scene revision ${t1.revision}`]));
    expect(new Set([...r2.route, ...r2.graphics, ...r2.av].map((x) => x.Source))).toEqual(new Set([`take ${t2.number} "After rename", scene revision ${t2.revision}`]));
    expect(new Set(rLive.av.map((x) => x.Source))).toEqual(new Set([`live scene, revision ${scene.revision}`]));
    expect(t2.revision).toBeGreaterThan(t1.revision);
    expect(scene.revision).toBeGreaterThan(t2.revision);
    // The same take exported twice is byte-identical (the #298 expectation).
    const [a, b] = [await stored(p2), await stored(p2again)];
    for (const k of Object.keys(FILES) as (keyof typeof FILES)[]) expect(b[k], k).toEqual(a[k]);

    // Stop order: the route sheet follows the stored plan.json of the same package.
    for (const id of [p1, p2]) {
      const storedPlan = JSON.parse(await fileOf(id, "experience/plan.json")) as SavedExperiencePlan;
      const sheet = rows(new TextEncoder().encode(await fileOf(id, FILES.route)), ROUTE_HEADER);
      expect(sheet.map((x) => x["Stop ID"])).toEqual(storedPlan.routes[0].stopIds);
      expect(sheet.map((x) => x["Zone ID"])).toEqual(storedPlan.routes[0].zoneIds);
    }

    // Renamed zone: take 1 keeps the old name in every schedule, take 2 the new one in every schedule.
    const zoneNames = (r: ReturnType<typeof read>) => new Set([...r.route, ...r.graphics, ...r.av].filter((x) => x["Zone ID"] === "zone-1").map((x) => x.Zone));
    expect(zoneNames(r1)).toEqual(new Set(["Experience stand"]));
    expect(zoneNames(r2)).toEqual(new Set([NAME]));
    // Documented encoding: every cell quoted, inner quotes doubled, CRLF, UTF-8 bytes unchanged.
    const raw2 = await fileOf(p2, FILES.av);
    expect(raw2).toContain(`"${NAME.replace(/"/g, '""')}"`);
    expect(raw2.split("\r\n").length).toBeGreaterThan(2);
    expect(new TextDecoder().decode(new TextEncoder().encode(raw2))).toBe(raw2);

    // Relocated speaker: frozen zone and coordinates in take 1, the new ones in take 2, grid label consistent.
    const speaker = (r: ReturnType<typeof read>) => r.av.find((x) => x["Device ID"] === "e-speaker")!;
    expect([speaker(r1)["Zone ID"], speaker(r1)["X (m)"], speaker(r1)["Z (m)"], speaker(r1).Grid]).toEqual(["zone-2", "5", "-3", "C5/R-3"]);
    expect([speaker(r2)["Zone ID"], speaker(r2).Zone, speaker(r2)["X (m)"], speaker(r2)["Z (m)"], speaker(r2).Grid]).toEqual(["zone-1", NAME, "2", "2", "C2/R2"]);
    expect(speaker(rLive)["X (m)"]).toBe("3");

    // Equal labels, separate stable ids; the moved panel keeps material and size, take 1 keeps its position.
    const panels = (r: ReturnType<typeof read>) => r.graphics.filter((x) => x.Surface === "Arrival graphic");
    expect(panels(r1).map((x) => [x["Surface ID"], x["Object ID"]])).toEqual([["e-graphic", "graphic"], ["e-graphic-2", "graphic-2"]]);
    const [g1, g2] = [r1, r2].map((r) => r.graphics.find((x) => x["Surface ID"] === "e-graphic")!);
    for (const f of ["Width (m)", "Height (m)", "Depth (m)", "Material key", "Material", "Y (m)"]) expect(g2[f], f).toBe(g1[f]);
    expect([g1["X (m)"], g1["Z (m)"], g2["X (m)"], g2["Z (m)"]]).toEqual(["-7", "-3", "-6", "-2"]);

    // Y centre against the fixture's own dimensions (museum.json, not Scenographist output).
    expect(Number(g1["Y (m)"])).toBe(fixture.position.y);
    expect(Number(g1["Y (m)"]) - Number(g1["Height (m)"]) / 2).toBe(fixture.position.y - fixture.size.height / 2);
    expect(fixture.position.y - fixture.size.height / 2).toBe(0);
    expect(Number(g1["Bottom (m)"])).toBe(fixture.position.y - fixture.size.height / 2);

    // Notes: commas, quotes and backslashes verbatim; a formula-like note gets the documented apostrophe.
    expect(r1.graphics.find((x) => x["Surface ID"] === "e-graphic-2")!.Notes).toBe(NOTE);
    expect(r1.graphics.find((x) => x["Surface ID"] === "e-graphic-3")!.Notes).toBe(`'${FORMULA}`);
    expect(JSON.parse(await fileOf(p1, "experience/plan.json")).equipment.find((e: { id: string }) => e.id === "e-graphic-2").notes).toBe(NOTE);

    // The installation + notes convention, refused case: a supply capacity typed as a rating with no
    // source (16 A x 230 V = 3680 W) is rejected by the #133 schema, so it cannot become an unsourced load.
    const capacityAsRating = { ...experienceOf(scene)!, equipment: [...experienceOf(scene)!.equipment.filter((e) => e.id !== "e-stand"),
      { id: "e-stand", objectId: "stand", zoneId: "zone-2", kind: "installation" as const, ratedWatts: 3680, powerSource: "unknown" as const, notes: "Power point FB-1: 16 A single-phase, 230 V" }] };
    const refused = await requestAs(user, `/api/scenes/${scene.id}/ops`, json("POST", { baseRevision: scene.revision, ops: [experienceOp(capacityAsRating)] }));
    expect(refused.status).toBe(422);
    expect(await refused.text()).toContain("Known power needs an explicit source");
    // Two takes and four packages: 1 to 2 seconds, and 5.9 on a slow CI machine.
  }, 15_000);
});
