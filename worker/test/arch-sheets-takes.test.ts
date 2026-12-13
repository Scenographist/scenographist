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
 *
 * B110 (#492) and B111 (#493) add comparisons that do not use the writers: the
 * plan's walls and openings are measured from the stored PDF's vectors at the
 * sheet's scale and compared with the take's scene (`pdf-vectors.ts`,
 * `arch-sheet-oracle.ts`), separately from the label; and every one of the
 * schedule's 17 columns is compared for every row, with missing, extra and
 * repeated rows refused. Altered copies of the stored sheets (a stale plan under
 * the other take's label, moved vertices, changed cells and rows) must each
 * fail for a named reason.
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
import { moveVertices, relabel } from "./pdf-vectors";
import { SCHEDULE_COLUMNS, editSchedule, expectedScheduleRows, measurePlan, planGeometryProblems, planLabelProblems, scheduleProblems, type Problem } from "./arch-sheet-oracle";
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

/** Freeze take A and export it; make the edits; freeze and export take B; export A again. All files are read back from storage. */
async function takesAB() {
  const a = await freeze("A");
  const sceneA = scene;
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
  const sceneB = scene;
  const second = await exportBim(b.id);
  const again = await exportBim(a.id);

  const sourceA = `take ${a.number} "A", scene revision ${a.revision}`, sourceB = `take ${b.number} "B", scene revision ${b.revision}`;
  return { a, b, first, second, again, sceneA, sceneB, sourceA, sourceB };
}
const kinds = (problems: Problem[]) => [...new Set(problems.map((p) => p.kind))].sort();

describe("architectural sheets from one take, across takes A and B (#140 H3)", () => {
  it("states each take's openings, plan and route, and keeps A's values after B", async () => {
    const { a, b, first, second, again, sourceA, sourceB } = await takesAB();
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

  it("measures each stored plan's walls and openings at 1:50 against its take's scene, apart from the label (B110)", async () => {
    const { first, second, again, sceneA, sceneB, sourceA, sourceB } = await takesAB();
    const ma = await measurePlan(first.files.plan), mb = await measurePlan(second.files.plan), mAgain = await measurePlan(again.files.plan);

    // Each stored sheet draws its own take: A, B, and A again after B.
    expect(planGeometryProblems(ma, sceneA.objects)).toEqual([]);
    expect(planGeometryProblems(mb, sceneB.objects)).toEqual([]);
    expect(planGeometryProblems(mAgain, sceneA.objects)).toEqual([]);
    // The measured values themselves, in metres at the sheet's stated scale; the scale bar agrees with it.
    const measured = (m: typeof ma) => ({
      scale: m.statedScale, bar: Number(m.barScale.toFixed(6)), walls: m.walls.length, openings: m.openings.length,
      spacing: Number((m.walls[1].cx - m.walls[0].cx).toFixed(4)), door: Number(m.openings[0].long.toFixed(4)),
    });
    expect(measured(ma)).toEqual({ scale: 50, bar: 50, walls: 2, openings: 3, spacing: 8.5, door: 1 });
    expect(measured(mb)).toEqual({ scale: 50, bar: 50, walls: 2, openings: 3, spacing: 8, door: 1.2 });
    expect(measured(mAgain)).toEqual(measured(ma));
    // The label is its own check, on the sheet's text.
    expect(planLabelProblems(ma.texts, sourceA)).toEqual([]);
    expect(planLabelProblems(mb.texts, sourceB)).toEqual([]);
    expect(planLabelProblems(mAgain.texts, sourceA)).toEqual([]);
    // Each stored sheet is refused for the other take, on both checks.
    expect(kinds(planGeometryProblems(ma, sceneB.objects))).toEqual(["door width", "opening position", "wall spacing"]);
    expect(kinds(planGeometryProblems(mb, sceneA.objects))).toEqual(["door width", "opening position", "wall spacing"]);
    expect(kinds(planLabelProblems(ma.texts, sourceB))).toEqual(["source label"]);

    // Stale plan: take A's stored linework under take B's label. Its text is take B's text exactly,
    // so the text assertions above cannot tell it from B's sheet.
    const stale = await relabel(first.files.plan, sourceA, sourceB);
    const staleText = (await pdfText(stale)).text;
    expect(staleText).toBe((await pdfText(second.files.plan)).text);
    expect(staleText).toContain(`Units: metres · Source: ${sourceB}`);
    expect(staleText.match(/^12\.0 m$/gm)).toHaveLength(2);
    const ms = await measurePlan(stale);
    expect(planLabelProblems(ms.texts, sourceB)).toEqual([]);
    const staleProblems = planGeometryProblems(ms, sceneB.objects);
    expect(kinds(staleProblems)).toEqual(["door width", "opening position", "wall spacing"]);
    expect(staleProblems.filter((p) => p.kind === "wall spacing").map((p) => p.message)).toEqual(["wall-bc is drawn 8.50 m from wall-ab, the scene has 8.00 m"]);
    expect(staleProblems.filter((p) => p.kind === "door width").map((p) => p.message)).toEqual(["door-ab is drawn 1.00 m wide, the scene has 1.20 m"]);

    // Right geometry, wrong label: take B's stored linework under take A's label fails the label check only.
    const mislabelled = await measurePlan(await relabel(second.files.plan, sourceB, sourceA));
    expect(planGeometryProblems(mislabelled, sceneB.objects)).toEqual([]);
    expect(planLabelProblems(mislabelled.texts, sourceB)).toEqual([
      { kind: "source label", message: `the sheet says "Units: metres · Source: ${sourceA}", expected "Units: metres · Source: ${sourceB}"` },
    ]);

    // Moved vertices in take B's stored sheet, down to 2 mm in the building (0.04 mm on paper).
    const pointsPerMetre = (1000 / mb.statedScale) * (72 / 25.4);
    const near = (v: number, w: number) => Math.abs(v - w) < 1e-6;
    const wall = mb.walls[1].pt, doorAb = mb.openings[0].pt;
    const wallShifts = [-0.5, -0.25, -0.05, -0.002, 0.002, 0.05, 0.25, 0.5], doorDeltas = [-0.2, -0.05, -0.002, 0.002, 0.05, 0.2];
    let wallRefused = 0, doorRefused = 0;
    for (const d of wallShifts) {
      // The partition and the openings in it (same edges) move d metres across the sheet.
      const m = await measurePlan(await moveVertices(second.files.plan, (p) => (near(p.x, wall.minX) || near(p.x, wall.maxX) ? { x: p.x + d * pointsPerMetre, y: p.y } : null)));
      const found = planGeometryProblems(m, sceneB.objects);
      expect(kinds(found), `wall moved ${d} m`).toEqual(["opening position", "wall spacing"]);
      expect(planLabelProblems(m.texts, sourceB)).toEqual([]);
      wallRefused += found.some((p) => p.kind === "wall spacing") ? 1 : 0;
    }
    for (const d of doorDeltas) {
      // One end of door A/B moves d metres along its wall: the door is d wider (or narrower).
      const m = await measurePlan(await moveVertices(second.files.plan, (p) => (p.x > doorAb.minX - 1e-6 && p.x < doorAb.maxX + 1e-6 && near(p.y, doorAb.maxY) ? { x: p.x, y: p.y + d * pointsPerMetre } : null)));
      const found = planGeometryProblems(m, sceneB.objects);
      expect(kinds(found), `door end moved ${d} m`).toEqual(["door width", "opening position"]);
      expect(Number(m.openings[0].long.toFixed(4))).toBe(Number((1.2 + d).toFixed(4)));
      doorRefused += found.some((p) => p.kind === "door width") ? 1 : 0;
    }
    expect({ wallRefused, doorRefused }).toEqual({ wallRefused: wallShifts.length, doorRefused: doorDeltas.length });
  });

  it("compares all 17 schedule columns for every row and refuses missing, extra and repeated rows (B111)", async () => {
    const { first, second, again, sceneA, sceneB, sourceA, sourceB } = await takesAB();
    expect([...SCHEDULE_COLUMNS]).toEqual(OPENING_HEADER);
    expect(SCHEDULE_COLUMNS).toHaveLength(17);
    const expectedA = expectedScheduleRows(sceneA.objects, sourceA), expectedB = expectedScheduleRows(sceneB.objects, sourceB);
    expect(expectedB.map((r) => r["Opening ID"])).toEqual(["door-ab", "door-bc", "win-bc"]);

    // Baselines: each stored schedule against its own take, and A again after B.
    expect(scheduleProblems(text(first.files.openings), expectedA)).toEqual([]);
    expect(scheduleProblems(text(second.files.openings), expectedB)).toEqual([]);
    expect(scheduleProblems(text(again.files.openings), expectedA)).toEqual([]);
    // Take A's stored schedule is not take B's: the three edited cells and every row's Source.
    expect(scheduleProblems(text(first.files.openings), expectedB).map((p) => p.message.split(":")[0])).toEqual([
      "door-ab · Width (m)", "door-ab · Source", "door-bc · X (m)", "door-bc · Source", "win-bc · X (m)", "win-bc · Source",
    ]);

    const stored = text(second.files.openings);
    const check = (csvText: string) => scheduleProblems(csvText, expectedB);
    // Re-serialising the stored schedule unchanged still passes: a failure below is the edit, not the rewrite.
    expect(check(editSchedule(stored, (r) => r))).toEqual([]);
    const col = (name: (typeof SCHEDULE_COLUMNS)[number]) => SCHEDULE_COLUMNS.indexOf(name);
    const setCell = (id: string, column: (typeof SCHEDULE_COLUMNS)[number], from: string, to: string) =>
      editSchedule(stored, (records) => {
        const row = records.find((r) => r[0] === id)!;
        expect(row[col(column)]).toBe(from);
        row[col(column)] = to;
        return records;
      });
    let refused = 0;
    const refuse = (csvText: string, want: string[], label: string) => {
      const found = check(csvText);
      expect(kinds(found), label).toEqual(want);
      refused += found.length ? 1 : 0;
      return found;
    };

    // The three altered copies named by the audit.
    expect(refuse(setCell("door-bc", "X (m)", "3", "3.25"), ["cell"], "X 3.25").map((p) => p.message)).toEqual(['door-bc · X (m): the schedule says "3.25", the scene gives "3"']);
    expect(refuse(setCell("door-ab", "Width (m)", "1.2", "1.4"), ["cell"], "door 1.4 m").map((p) => p.message)).toEqual(['door-ab · Width (m): the schedule says "1.4", the scene gives "1.2"']);
    expect(refuse(editSchedule(stored, (r) => [r[0], r[0], ...r.slice(1)]), ["repeated row"], "repeated door row").map((p) => p.message)).toEqual(["door-ab has more than one row (row 2)"]);
    expect(refused).toBe(3);

    // Every cell of every row, one at a time: 3 rows × 17 columns.
    const changedValue = (v: string) => (v !== "" && !Number.isNaN(Number(v)) ? String(Number(v) + 0.25) : `${v}x`);
    let cells = 0, keyCells = 0;
    for (const row of expectedB)
      for (const column of SCHEDULE_COLUMNS) {
        const id = row["Opening ID"], to = changedValue(row[column]);
        const found = refuse(setCell(id, column, row[column], to), column === "Opening ID" ? ["extra row", "missing row"] : ["cell"], `${id} ${column}`);
        if (column === "Opening ID") keyCells++;
        else {
          expect(found.map((p) => p.message)).toEqual([`${id} · ${column}: the schedule says "${to}", the scene gives "${row[column]}"`]);
          cells++;
        }
      }
    expect({ cells, keyCells }).toEqual({ cells: 48, keyCells: 3 });

    // Rows: each one repeated (next to itself, and at the end), removed, and copied under a new ID.
    let repeated = 0, missing = 0, extra = 0;
    for (let i = 0; i < expectedB.length; i++) {
      const id = expectedB[i]["Opening ID"];
      refuse(editSchedule(stored, (r) => [...r.slice(0, i + 1), r[i], ...r.slice(i + 1)]), ["repeated row"], `${id} repeated in place`);
      refuse(editSchedule(stored, (r) => [...r, r[i]]), ["repeated row"], `${id} repeated at the end`);
      repeated += 2;
      expect(refuse(editSchedule(stored, (r) => r.filter((_, j) => j !== i)), ["missing row"], `${id} removed`).map((p) => p.message)).toEqual([`${id} has no row`]);
      missing++;
      refuse(editSchedule(stored, (r) => [...r, [`${id}-copy`, ...r[i].slice(1)]]), ["extra row"], `${id} copied as a new opening`);
      extra++;
    }
    expect({ repeated, missing, extra }).toEqual({ repeated: 6, missing: 3, extra: 3 });
    expect(refused).toBe(3 + 51 + 12);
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
