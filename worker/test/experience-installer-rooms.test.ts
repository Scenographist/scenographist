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
    // The packet's usage note: Y (m) is the box centre, so bottom = Y - Height/2.
    const p = read(files);
    const graphic = p.graphics.find((x) => x["Surface ID"] === "e-graphic")!;
    expect([graphic["Y (m)"], graphic["Height (m)"], Number(graphic["Y (m)"]) - Number(graphic["Height (m)"]) / 2]).toEqual(["1.2", "2.4", 0]);
    expect(p.av.map((x) => [x["Device ID"], x["Y (m)"], x["Rated power (W)"], x["Power evidence"]])).toEqual([
      ["e-screen", "1", "", "missing"], ["e-speaker", "0.5", "", "missing"], ["e-stand", "0.5", "", "missing"],
    ]);
  });
});
