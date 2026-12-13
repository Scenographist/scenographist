/**
 * #488: one take name, number and revision across a package. The BIM pack of
 * the synthetic three-room museum (walls and openings for the plan and opening
 * schedule, a saved experience preset for the stand drawing, graphics, route
 * and power/AV schedules) is exported from a take, and the take is renamed
 * between two file writes. Every file is read back from storage and its source
 * label compared with the others and with the readiness view.
 * Synthetic fixture only; local, disposable D1 and R2.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:test";
import museum from "../../tests/fixtures/experience/museum.json";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { handleQueueBatch, type QueueBody } from "../queue";
import type { ExportMessage } from "../services/export/handler";
import type { PackageReadiness } from "../services/export/readiness";
import { pdfText } from "./pdf-text";
import { experienceOp, savedExperienceSchema, type SavedExperiencePlan } from "../../shared/lens/experience/saved";
import type { Scene, SceneObjectInput } from "../../shared/scene";

const PDFS = ["bim/plan.pdf", "experience/stand-drawing.pdf"];
const CSVS = ["bim/opening-schedule.csv", "experience/graphics-schedule.csv", "experience/power-av-schedule.csv", "experience/visitor-route.csv"];
const SHEETS = [...PDFS, ...CSVS];

const part = (id: string, over: Partial<SceneObjectInput>): SceneObjectInput => ({
  id, parentId: null, name: id, group: "set", role: "", kind: "wall", params: {},
  position: { x: 0, y: 1.5, z: 0 }, size: { width: 0.2, depth: 12, height: 3 }, rotation: { x: 0, y: 0, z: 0 },
  status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false, ...over,
});
const ARCH: SceneObjectInput[] = [
  part("wall-ab", { name: "Partition A/B", position: { x: -5, y: 1.5, z: 0 } }),
  part("door-ab", { name: "Door A/B", kind: "opening", parentId: "wall-ab", params: { type: "door", hinge: "right" }, position: { x: -5, y: 1.05, z: 0 }, size: { width: 0.2, depth: 1, height: 2.1 } }),
];

let user: TestUser, scene: Scene, sent: ExportMessage[];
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
  user = await registerUser("take-identity@example.test");
  const p = await requestAs(user, "/api/projects", json("POST", { title: "Take identity", category: "stage-design", chatType: "concept" }));
  const projectId = ((await p.json()) as { id: string }).id;
  scene = (await (await requestAs(user, `/api/projects/${projectId}/scenes`, json("POST", { title: "Museum (synthetic)", bounds: museum.scene.bounds }))).json()) as Scene;
  const objects = museum.scene.objects.map(({ provenance: _p, ...o }) => o) as unknown as SceneObjectInput[];
  await setOps([...objects, ...ARCH].map((object) => ({ type: "add", object })));
  await setOps([experienceOp(threeRooms())]);
  sent = [];
  vi.spyOn(env.GENERATION_QUEUE as unknown as Queue<QueueBody>, "sendBatch").mockImplementation(async (messages) => {
    sent.push(...[...messages].map((m) => m.body as ExportMessage));
    return {} as QueueSendBatchResponse;
  });
});
afterEach(() => vi.restoreAllMocks());

type Delivered = Message<QueueBody> & { acked: boolean; retried: boolean };
async function deliver(bodies: QueueBody[], attempts = 1) {
  const messages = bodies.map((body, i) => ({
    id: `m${i}`, timestamp: new Date(), body, attempts, acked: false, retried: false,
    ack() { this.acked = true; }, retry() { this.retried = true; },
  })) as unknown as Delivered[];
  await handleQueueBatch({ queue: "scenographist-generation", messages, ackAll() {}, retryAll() {} } as unknown as MessageBatch<QueueBody>, env);
  return messages;
}

async function freeze(name: string) {
  const res = await requestAs(user, `/api/scenes/${scene.id}/takes`, json("POST", { name }));
  expect(res.status).toBe(201);
  const take = (await res.json()) as { id: string; number: number };
  const revision = scene.revision;
  scene = await current();
  return { ...take, revision };
}
async function rename(takeId: string, name: string) {
  expect((await requestAs(user, `/api/takes/${takeId}`, json("PATCH", { name }))).status).toBe(200);
}
/** Create a BIM package from the take; nothing is written until its messages are delivered. */
async function create(takeId: string) {
  sent = [];
  const res = await requestAs(user, `/api/scenes/${scene.id}/exports`, json("POST", { kind: "bim", options: { takeId } }));
  expect(res.status).toBe(202);
  const { id } = (await res.json()) as { id: string };
  const files = (await env.DB.prepare("SELECT id, path FROM export_files WHERE package_id = ?").bind(id).all<{ id: string; path: string }>()).results;
  const byPath = new Map(files.map((f) => [f.path, f.id]));
  for (const path of SHEETS) expect(byPath.has(path), path).toBe(true);
  const messages = [...sent];
  const forPaths = (paths: string[]) => messages.filter((m) => "fileId" in m && paths.includes(files.find((f) => f.id === m.fileId)!.path));
  const rest = (paths: string[]) => messages.filter((m) => !forPaths(paths).includes(m));
  return { id, messages, forPaths, rest };
}

const LABEL = /take (\d+) "([^"]*)", scene revision (\d+)/g;
/** The distinct take labels each sheet of a stored package states. */
async function labels(packageId: string) {
  const out: Record<string, string[]> = {};
  for (const path of SHEETS) {
    const object = await env.BUCKET.get(`users/${user.id}/exports/${packageId}/${path}`);
    expect(object, path).not.toBeNull();
    const bytes = new Uint8Array(await object!.arrayBuffer());
    const text = path.endsWith(".pdf") ? (await pdfText(bytes)).text : new TextDecoder().decode(bytes).replaceAll('""', '"');
    out[path] = [...new Set([...text.matchAll(LABEL)].map((m) => `${m[1]}|${m[2]}|${m[3]}`))];
  }
  return out;
}
const readiness = async (id: string) => (await (await requestAs(user, `/api/exports/${id}/readiness`)).json()) as PackageReadiness;
const every = (label: string) => Object.fromEntries(SHEETS.map((path) => [path, [label]]));

describe("one take name, number and revision across a package (#488)", () => {
  it("control: with no rename every sheet and readiness state the same take", async () => {
    const take = await freeze("A");
    const pkg = await create(take.id);
    await deliver(pkg.messages);
    expect(await labels(pkg.id)).toEqual(every(`${take.number}|A|${take.revision}`));
    const r = await readiness(pkg.id);
    expect(r.status).toBe("succeeded");
    expect(r.source.take).toEqual({ id: take.id, number: take.number, name: "A", revision: take.revision, available: true });
  });

  it.each([
    ["the PDFs are written, then the take is renamed, then the CSVs", PDFS],
    ["the CSVs are written, then the take is renamed, then the PDFs", CSVS],
  ])("%s: every file and readiness keep the captured name", async (_name, first) => {
    const take = await freeze("A");
    const pkg = await create(take.id);
    await deliver(pkg.forPaths(first));
    await rename(take.id, "Renamed");
    await deliver(pkg.rest(first));
    expect(await labels(pkg.id)).toEqual(every(`${take.number}|A|${take.revision}`));
    const r = await readiness(pkg.id);
    expect(r.status).toBe("succeeded");
    expect(r.ready).toBe(true);
    expect(r.source.take).toEqual({ id: take.id, number: take.number, name: "A", revision: take.revision, available: true });
    expect(r.source.revision).toBe(take.revision);
  });

  it("a retried file uses the captured name, and a package created after the rename carries the new one", async () => {
    const take = await freeze("A");
    const pkg = await create(take.id);
    // The opening schedule's first delivery fails before anything is written.
    const [schedule] = pkg.forPaths(["bim/opening-schedule.csv"]);
    const prepare = env.DB.prepare.bind(env.DB);
    let fail = true;
    const fault = vi.spyOn(env.DB, "prepare").mockImplementation((sql: string) => {
      if (fail && sql.startsWith("SELECT * FROM export_files")) throw new Error("D1_ERROR: synthetic database outage");
      return prepare(sql);
    });
    const [failed] = await deliver([schedule]);
    expect(failed).toMatchObject({ acked: false, retried: true });
    fail = false;
    fault.mockRestore();
    await deliver(pkg.forPaths(PDFS));
    await rename(take.id, "Renamed");
    // The retry, and every file not yet written, come after the rename.
    const [retried] = await deliver([schedule], 2);
    expect(retried).toMatchObject({ acked: true, retried: false });
    await deliver(pkg.rest([...PDFS, "bim/opening-schedule.csv"]));
    expect(await labels(pkg.id)).toEqual(every(`${take.number}|A|${take.revision}`));

    const later = await create(take.id);
    await deliver(later.messages);
    expect(await labels(later.id)).toEqual(every(`${take.number}|Renamed|${take.revision}`));
    expect((await readiness(later.id)).source.take).toMatchObject({ number: take.number, name: "Renamed", revision: take.revision });
    // The earlier package is unchanged by the later one.
    expect((await readiness(pkg.id)).source.take).toMatchObject({ number: take.number, name: "A", revision: take.revision });
    expect(await labels(pkg.id)).toEqual(every(`${take.number}|A|${take.revision}`));
  });

  it.each([
    ["stored before the record (no take_source)", null],
    ["whose record is malformed", '{"id":1}'],
  ])("a package %s falls back to the take row, as before", async (_name, stored) => {
    const take = await freeze("A");
    const pkg = await create(take.id);
    await env.DB.prepare("UPDATE export_packages SET take_source = ? WHERE id = ?").bind(stored, pkg.id).run();
    await rename(take.id, "Renamed");
    await deliver(pkg.messages);
    expect(await labels(pkg.id)).toEqual(every(`${take.number}|Renamed|${take.revision}`));
    const r = await readiness(pkg.id);
    expect(r.status).toBe("succeeded");
    expect(r.source.take).toEqual({ id: take.id, number: take.number, name: "Renamed", revision: take.revision, available: true });
  });

  it("a deleted take leaves the captured name on the files still to be written and on readiness", async () => {
    const take = await freeze("A");
    const pkg = await create(take.id);
    await deliver(pkg.forPaths(PDFS));
    await env.DB.prepare("DELETE FROM takes WHERE id = ?").bind(take.id).run();
    await deliver(pkg.rest(PDFS));
    expect(await labels(pkg.id)).toEqual(every(`${take.number}|A|${take.revision}`));
    const r = await readiness(pkg.id);
    expect(r.source.take).toEqual({ id: take.id, number: take.number, name: "A", revision: take.revision, available: false });
    expect(r.blockers).toContain("The source take has been deleted; the frozen snapshot is still the source.");
  });
});
