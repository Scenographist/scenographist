/**
 * #140 H3: the plan, opening dimensions and visitor route of one take, from
 * the stored BIM package. The three rooms of `museum.json` (Arrival stand,
 * Experience stand, Dwell) get walls with a door each between them, a window
 * and room volumes (original synthetic geometry). Take A is frozen; then a
 * wall moves, a door widens and two stops swap; take B is frozen. Both
 * packages are read back from storage, independently of the writers:
 *  - bim/opening-schedule.csv: one row per opening, stable opening and host
 *    wall IDs, width/height/bottom, and the take it came from;
 *  - bim/plan.pdf: the dimensioned plan, stating its units and source take;
 *  - joined by IDs, A→B shows exactly the edits, and A exported again after B
 *    is byte for byte the first A;
 *  - bim/scene.ifc: a wall hosting an opening is a bounding-box proxy with no
 *    host → void → opening relationship (IFC4). That loss is asserted here, so
 *    a change to it is seen.
 * Synthetic fixture only: no real venue, receiver or reviewer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:test";
import museum from "../../tests/fixtures/experience/museum.json";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { handleQueueBatch, type QueueBody } from "../queue";
import type { PackageReadiness } from "../services/export/readiness";
import { parseCsv } from "../services/export/csv";
import { pdfText } from "./pdf-text";
import { experienceOf, experienceOp, reorderExperienceStops, savedExperienceSchema, type SavedExperiencePlan } from "../../shared/lens/experience/saved";
import { ROUTE_HEADER } from "../../shared/lens/experience/packs";
import { OPENING_HEADER, openingScheduleCsv } from "../../shared/lens/arch/openings";
import type { Scene, SceneObjectInput } from "../../shared/scene";

const FILES = { openings: "bim/opening-schedule.csv", plan: "bim/plan.pdf", route: "experience/visitor-route.csv", ifc: "bim/scene.ifc" } as const;

const part = (id: string, over: Partial<SceneObjectInput>): SceneObjectInput => ({
  id, parentId: null, name: id, group: "set", role: "", kind: "wall", params: {},
  position: { x: 0, y: 1.5, z: 0 }, size: { width: 0.2, depth: 12, height: 3 }, rotation: { x: 0, y: 0, z: 0 },
  status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false, ...over,
});
/** Two partitions across the 20 × 12 m venue, clear of the fixture's stands, a door in each and a window in the second. */
const ARCH: SceneObjectInput[] = [
  part("wall-ab", { name: "Partition A/B", position: { x: -5, y: 1.5, z: 0 } }),
  part("wall-bc", { name: "Partition B/C", position: { x: 3.5, y: 1.5, z: 0 } }),
  part("door-ab", { name: "Door A/B", kind: "opening", parentId: "wall-ab", params: { type: "door", hinge: "right" }, position: { x: -5, y: 1.05, z: 0 }, size: { width: 0.2, depth: 1, height: 2.1 } }),
  part("door-bc", { name: "Door B/C", kind: "opening", parentId: "wall-bc", params: { type: "door" }, position: { x: 3.5, y: 1.05, z: 2 }, size: { width: 0.2, depth: 0.9, height: 2.1 } }),
  part("win-bc", { name: "Window B/C", kind: "opening", parentId: "wall-bc", params: { type: "window" }, position: { x: 3.5, y: 1.6, z: -3 }, size: { width: 0.2, depth: 1.5, height: 1.2 } }),
  part("room-a", { name: "Arrival", kind: "volume", role: "room", position: { x: -7.5, y: 1.5, z: 0 }, size: { width: 5, depth: 12, height: 3 } }),
  part("room-b", { name: "Experience", kind: "volume", role: "room", position: { x: -0.75, y: 1.5, z: 0 }, size: { width: 8.5, depth: 12, height: 3 } }),
  part("room-c", { name: "Dwell", kind: "volume", role: "room", position: { x: 6.75, y: 1.5, z: 0 }, size: { width: 6.5, depth: 12, height: 3 } }),
];

let user: TestUser, scene: Scene, sent: { body: QueueBody }[];
const current = async () => (await (await requestAs(user, `/api/scenes/${scene.id}`)).json()) as Scene;
async function setOps(ops: unknown[]) {
  const res = await requestAs(user, `/api/scenes/${scene.id}/ops`, json("POST", { baseRevision: scene.revision, ops }));
  expect(res.status, await res.clone().text()).toBe(200);
  scene = await current();
}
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
  user = await registerUser("arch-sheets@example.invalid");
  const p = await requestAs(user, "/api/projects", json("POST", { title: "Three rooms, walls", category: "stage-design", chatType: "concept" }));
  const projectId = ((await p.json()) as { id: string }).id;
  scene = (await (await requestAs(user, `/api/projects/${projectId}/scenes`, json("POST", { title: "Museum (synthetic)", bounds: museum.scene.bounds }))).json()) as Scene;
  const objects = museum.scene.objects.map(({ provenance: _p, ...o }) => o) as unknown as SceneObjectInput[];
  await setOps([...objects, ...ARCH].map((object) => ({ type: "add", object })));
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
async function freeze(name: string) {
  const res = await requestAs(user, `/api/scenes/${scene.id}/takes`, json("POST", { name }));
  expect(res.status).toBe(201);
  const take = (await res.json()) as { id: string; number: number };
  const revision = scene.revision;
  scene = await current();
  return { ...take, revision };
}
async function exportBim(takeId: string) {
  sent = [];
  const res = await requestAs(user, `/api/scenes/${scene.id}/exports`, json("POST", { kind: "bim", options: { takeId } }));
  expect(res.status).toBe(202);
  const { id } = (await res.json()) as { id: string };
  await handleQueueBatch(batch(sent.map((m) => m.body)), env);
  const files = {} as Record<keyof typeof FILES, Uint8Array>;
  for (const [k, path] of Object.entries(FILES) as [keyof typeof FILES, string][]) {
    const object = await env.BUCKET.get(`users/${user.id}/exports/${id}/${path}`);
    expect(object, path).not.toBeNull();
    files[k] = new Uint8Array(await object!.arrayBuffer());
  }
  const readiness = (await (await requestAs(user, `/api/exports/${id}/readiness`)).json()) as PackageReadiness;
  return { id, files, readiness };
}
type Row = Record<string, string>;
function rows(bytes: Uint8Array, header: string[]): Row[] {
  const [head, ...body] = parseCsv(new TextDecoder().decode(bytes));
  expect(head).toEqual(header);
  for (const r of body) expect(r).toHaveLength(header.length);
  return body.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]])));
}
function changed(a: Row[], b: Row[], key: string) {
  const before = new Map(a.map((r) => [r[key], r]));
  const out: Record<string, string[]> = {};
  for (const r of b) {
    const fields = Object.keys(r).filter((f) => f !== "Source" && r[f] !== before.get(r[key])?.[f]);
    if (fields.length) out[r[key]] = fields;
  }
  return out;
}
const text = (b: Uint8Array) => new TextDecoder().decode(b);

describe("architectural sheets from one take, across takes A and B (#140 H3)", () => {
  it("states each take's openings, plan and route, and keeps A's values after B", async () => {
    const a = await freeze("A");
    const first = await exportBim(a.id);

    // A wall moves 0.5 m (to x 3) with its openings, a door widens 1.0 → 1.2 m, two stops swap.
    const moved = (id: string) => ({ ...scene.objects.find((o) => o.id === id)!.position, x: 3 });
    const door = scene.objects.find((o) => o.id === "door-ab")!;
    await setOps([
      ...["wall-bc", "door-bc", "win-bc"].map((id) => ({ type: "move", id, position: moved(id) })),
      { type: "resize", id: "door-ab", size: { ...door.size, depth: 1.2 } },
      experienceOp(reorderExperienceStops(experienceOf(scene)!, "route-0", ["stop-experience", "stop-arrival", "stop-dwell"])),
    ]);
    const b = await freeze("B");
    const second = await exportBim(b.id);
    const again = await exportBim(a.id);

    const sourceA = `take ${a.number} "A", scene revision ${a.revision}`, sourceB = `take ${b.number} "B", scene revision ${b.revision}`;
    const oa = rows(first.files.openings, OPENING_HEADER), ob = rows(second.files.openings, OPENING_HEADER);
    // One row per opening, its host wall by ID, dimensions in metres, and its source.
    expect(oa.map((r) => [r["Opening ID"], r.Type, r["Host wall ID"], r["Width (m)"], r["Height (m)"], r["Bottom (m)"], r["Head (m)"], r.Hinge, r.Swing, r["X (m)"], r.Fit, r.Provenance])).toEqual([
      ["door-ab", "door", "wall-ab", "1", "2.1", "0", "2.1", "right", "in (default)", "-5", "within host wall", "exact"],
      ["door-bc", "door", "wall-bc", "0.9", "2.1", "0", "2.1", "left (default)", "in (default)", "3.5", "within host wall", "exact"],
      ["win-bc", "window", "wall-bc", "1.5", "1.2", "1", "2.2", "", "", "3.5", "within host wall", "exact"],
    ]);
    expect(new Set(oa.map((r) => r.Source))).toEqual(new Set([sourceA]));
    expect(new Set(ob.map((r) => r.Source))).toEqual(new Set([sourceB]));
    // Joined by opening ID, B differs from A by exactly the edits.
    expect(changed(oa, ob, "Opening ID")).toEqual({ "door-ab": ["Width (m)"], "door-bc": ["X (m)"], "win-bc": ["X (m)"] });
    expect(ob.find((r) => r["Opening ID"] === "door-ab")!["Width (m)"]).toBe("1.2");

    // Route: A keeps its order, B has the swap; stop IDs are the same set.
    const ra = rows(first.files.route, ROUTE_HEADER), rb = rows(second.files.route, ROUTE_HEADER);
    expect(ra.map((r) => r["Stop ID"])).toEqual(["stop-arrival", "stop-experience", "stop-dwell"]);
    expect(rb.map((r) => r["Stop ID"])).toEqual(["stop-experience", "stop-arrival", "stop-dwell"]);

    // Plan: units and the source take on the sheet; one dimension per wall (12 m partitions).
    const pa = (await pdfText(first.files.plan)).text, pb = (await pdfText(second.files.plan)).text;
    expect(pa).toContain(`Source: ${sourceA}`);
    expect(pb).toContain(`Source: ${sourceB}`);
    expect(pa).toContain(`Units: metres · Source: ${sourceA}`);
    for (const room of ["Arrival", "Experience", "Dwell"]) expect(pa).toContain(room);
    expect(pa.match(/^12\.0 m$/gm)).toHaveLength(2);

    // A exported again after B is the same text: the take, not the draft.
    expect(text(again.files.openings)).toBe(text(first.files.openings));
    expect(text(again.files.route)).toBe(text(first.files.route));
    expect((await pdfText(again.files.plan)).text).toBe(pa);

    // Readiness lists both sheets as ready, with their units and the take.
    for (const r of [first.readiness, second.readiness]) {
      expect(r.files.find((f) => f.path === FILES.openings)).toMatchObject({ state: "ready", fidelity: "exact", units: "metres and degrees" });
      expect(r.files.find((f) => f.path === FILES.plan)).toMatchObject({ state: "ready", fidelity: "exact" });
    }
    expect(first.readiness.source.take).toMatchObject({ id: a.id, revision: a.revision });

    // IFC4: a wall hosting an opening stays a proxy without a void relationship (a recorded loss).
    const ifc = text(first.files.ifc);
    expect(ifc).toContain("FILE_SCHEMA(('IFC4'))");
    expect(ifc).not.toMatch(/IFCRELVOIDSELEMENT|IFCOPENINGELEMENT/);
    expect(ifc).toContain("Partition A/B: bounding-box proxy; opening cuts and host relationships are unsupported.");
  });

  it("marks a reconstructed opening as visual only, and a scene with no walls or openings gets no sheets", async () => {
    const withProxy: Scene = { ...scene, objects: scene.objects.map((o) => (o.id === "win-bc" ? { ...o, provenance: "visual only" as const } : o)) };
    const r = rows(new TextEncoder().encode(openingScheduleCsv(withProxy, { revision: 1, take: null })), OPENING_HEADER);
    expect(r.find((x) => x["Opening ID"] === "win-bc")!.Provenance).toBe("visual only");
    expect(r.filter((x) => x.Provenance === "exact").map((x) => x["Opening ID"])).toEqual(["door-ab", "door-bc"]);

    const hidden = scene.objects.filter((o) => ARCH.some((x) => x.id === o.id) && (o.kind === "wall" || o.kind === "opening"));
    await setOps(hidden.map((o) => ({ type: "set visible", id: o.id, visible: false })));
    const plan = await requestAs(user, `/api/scenes/${scene.id}/exports/plan`, json("POST", { kind: "bim", options: {} }));
    const paths = ((await plan.json()) as { files: { path: string }[] }).files.map((f) => f.path);
    expect(paths).not.toContain(FILES.openings);
    expect(paths).not.toContain(FILES.plan);
  });
});
