/**
 * Readiness readback (#140): every written file in the Stage, BIM, previs and
 * engine packs, with an Experience preset, declares the units readiness
 * reports for it. Exchange files stay metric under an imperial display;
 * drawings follow it. The default and flat MVR stay separate, and the
 * generated proxy stays visual only in both. Synthetic fixture only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:test";
import { providerGlb } from "./fixtures/provider-assets";
import { resetDatabase, registerUser, requestAs, json, type TestUser } from "./helpers";
import { writeScene } from "../services/scene";
import { handleQueueBatch, type QueueBody } from "../queue";
import type { PackageReadiness } from "../services/export/readiness";
import { parseCsv } from "../services/export/csv";
import { readMvr, parseMatrix } from "../../shared/export/mvr";
import { mvrMatrix } from "../../shared/export/mvr-transform";
import { experienceOp } from "../../shared/lens/experience/saved";
import { defaultArchSettings } from "../../shared/lens/arch/schema";
import type { Scene, SceneObjectInput } from "../../shared/scene";
import { powerAvObjectInputs, powerAvPlan } from "../../tests/fixtures/experience/power-av";
import { primitive } from "./scene-fixtures";
import { pdfText } from "./pdf-text";

const fixtureParams = {
  type: "profile", mode: "1ch", channel: 1, universe: 1, address: 1, colour: "#ffffff", purpose: "Front",
  positionId: null, offset: 0, focus: { x: 0, y: 0, z: 0 }, beamAngle: 26,
};
let user: TestUser, scene: Scene, sent: { body: QueueBody }[];
const meshKey = () => `users/${user.id}/models/job-readback.glb`;

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("readback@example.invalid");
  const p = await requestAs(user, "/api/projects", json("POST", { title: "Readback", category: "stage-design", chatType: "concept" }));
  const projectId = ((await p.json()) as { id: string }).id;
  scene = (await (await requestAs(user, `/api/projects/${projectId}/scenes`, json("POST", { title: "Readback", bounds: { width: 20, depth: 12, height: 8 } }))).json()) as Scene;
  const truss: SceneObjectInput = primitive("box", "truss", { name: "Truss", position: { x: 0, y: 5, z: 2 }, size: { width: 6, height: 0.3, depth: 0.3 } });
  const spot: SceneObjectInput = primitive("box", "spot", {
    name: "Spot", kind: "fixture", group: "lights", role: "fixture", params: fixtureParams, parentId: "truss",
    position: { x: 1.5, y: 4.6, z: 2 }, rotation: { x: -40, y: 30, z: 0 }, size: { width: 0.3, height: 0.4, depth: 0.3 },
  });
  const ops = [truss, spot, ...powerAvObjectInputs()].map((object) => ({ type: "add", object }));
  expect((await requestAs(user, `/api/scenes/${scene.id}/ops`, json("POST", { baseRevision: scene.revision, ops }))).status).toBe(200);
  // A generated mesh: a visual proxy in every file that draws it.
  await env.BUCKET.put(meshKey(), providerGlb());
  const generated = await writeScene(env, user.id, scene.id,
    { baseRevision: scene.revision + 1, ops: [{ type: "add", object: primitive("box", "chair", { name: "Chair", group: "props", position: { x: 2, y: 0.5, z: 2 }, asset: meshKey() }) }] },
    "test", "generated asset");
  expect(generated.status).toBe(200);
  scene = (await (await requestAs(user, `/api/scenes/${scene.id}`)).json()) as Scene;
  await setOps([experienceOp(powerAvPlan(scene))]);
  sent = [];
  vi.spyOn(env.GENERATION_QUEUE as unknown as Queue<QueueBody>, "sendBatch").mockImplementation(async (messages) => {
    sent.push(...([...messages] as { body: QueueBody }[]));
    return {} as QueueSendBatchResponse;
  });
});
afterEach(() => vi.restoreAllMocks());

async function setOps(ops: unknown[]) {
  const res = await requestAs(user, `/api/scenes/${scene.id}/ops`, json("POST", { baseRevision: scene.revision, ops }));
  expect(res.status).toBe(200);
  scene = (await (await requestAs(user, `/api/scenes/${scene.id}`)).json()) as Scene;
}
const setDisplay = (units: "metric" | "imperial") => setOps([{ type: "set scene setting", key: "lens-arch", value: { ...defaultArchSettings, units } }]);
function batch(bodies: QueueBody[]) {
  const messages = bodies.map((body, i) => ({ id: `m${i}`, timestamp: new Date(), body, attempts: 1, ack() {}, retry() {} }));
  return { queue: "scenographist-generation", messages, ackAll() {}, retryAll() {} } as unknown as MessageBatch<QueueBody>;
}
async function startExport(kind: string, options: object = {}) {
  sent = [];
  const res = await requestAs(user, `/api/scenes/${scene.id}/exports`, json("POST", { kind, options }));
  expect(res.status).toBe(202);
  return ((await res.json()) as { id: string }).id;
}
async function exportAndWrite(kind: string, options: object = {}) {
  const id = await startExport(kind, options);
  await handleQueueBatch(batch(sent.map((m) => m.body)), env);
  return id;
}
const readiness = async (id: string) => (await (await requestAs(user, `/api/exports/${id}/readiness`)).json()) as PackageReadiness;
async function written(id: string) {
  const r = await readiness(id);
  const files = new Map<string, Uint8Array>();
  // Stored bytes, read from R2 directly: the download route is rate limited per user and is tested on its own.
  for (const f of r.files) {
    const object = await env.BUCKET.get(`users/${user.id}/exports/${id}/${f.path}`);
    expect(object, f.path).not.toBeNull();
    files.set(f.path, new Uint8Array(await object!.arrayBuffer()));
  }
  return { r, files };
}

/** Unit words declared by CSV header suffixes such as "Width (m)" or "Rated power (W)". */
const HEADER_UNITS: Record<string, string> = { m: "metres", m2: "square metres", s: "seconds", W: "watts", deg: "degrees", mm: "millimetres" };
function headerUnitWords(csv: string) {
  const header = parseCsv(csv)[0];
  return new Set(header.flatMap((h) => {
    const m = /\(([^)]+)\)\s*$/.exec(h);
    return m ? [HEADER_UNITS[m[1]] ?? `unknown unit ${m[1]}`] : [];
  }));
}
/** Unit words in a readiness units string: "metres, square metres and seconds" → {metres, square metres, seconds}. */
const reportedUnitWords = (units: string) => new Set(units.split(/,\s*|\s+and\s+/).map((w) => w.trim()).filter((w) => w && !/up\)?$|plan|display units/.test(w)));
const text = (b: Uint8Array) => new TextDecoder().decode(b);
/** A GLB's JSON chunk (text) and binary chunk. */
function glbParts(b: Uint8Array) {
  if (b.byteLength < 20) return { json: "", bin: b };
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), jsonLength = v.getUint32(12, true);
  return { json: new TextDecoder().decode(b.subarray(20, 20 + jsonLength)), bin: b.subarray(20 + jsonLength) };
}
const EXCHANGE = /\.(csv|dxf|usda|ifc|mvr|json|glb)$/;

/** Assert one written file declares what readiness says about it. */
async function assertDeclares(path: string, units: string, bytes: Uint8Array, display: "metric" | "imperial") {
  if (path.endsWith(".csv")) {
    expect([...headerUnitWords(text(bytes))].sort(), path).toEqual([...reportedUnitWords(units)].sort());
  } else if (path.endsWith(".pdf")) {
    const { text: t } = await pdfText(bytes);
    expect(units, path).toBe(`${display === "imperial" ? "feet and inches" : "metres"} (scene display units)`);
    // Every drawing labels its scale bar in the display unit.
    const lines = t.split("\n");
    expect(lines, path).toContain(display === "imperial" ? "ft" : "m");
    expect(lines, path).not.toContain(display === "imperial" ? "m" : "ft");
    if (path === "experience/stand-drawing.pdf") expect(t).toContain(`Units: ${display === "imperial" ? "feet and inches" : "metres"}`);
  } else if (path.endsWith(".dxf")) {
    expect(units).toBe("metres, Z up");
    expect(text(bytes)).toMatch(/\$INSUNITS\r?\n\s*70\r?\n\s*6\b/);
  } else if (path.endsWith(".usda")) {
    expect(units).toBe("centimetres, Y up");
    expect(text(bytes)).toContain("metersPerUnit = 0.01");
    expect(text(bytes)).toContain('upAxis = "Y"');
  } else if (path.endsWith(".ifc")) {
    expect(units).toBe("metres, Z up");
    expect(text(bytes)).toContain("IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)");
  } else if (path.endsWith(".mvr")) {
    expect(units).toBe("millimetres, Z up");
    const spot = readMvr(bytes).fixtures.find((f) => f.name === "Spot")!;
    // Stage stores world poses; a scene metre is 1000 MVR millimetres along each axis.
    expect(Math.hypot(...spot.matrix![3])).toBeGreaterThan(1000);
  } else if (path.endsWith(".glb")) {
    const { json: j } = glbParts(bytes);
    if (path.startsWith("models/")) expect(units, path).toBe("as generated (not rescaled)");
    else {
      expect(units, path).toBe("metres, Y up");
      expect(JSON.parse(j).extras, path).toMatchObject({ units: "metres", upAxis: "Y" });
    }
  } else if (path === "experience/plan.json") {
    expect(units).toBe("metres, X/Z plan (Y up)");
    expect(JSON.parse(text(bytes)).units).toBe("m");
  } else {
    expect(units, path).not.toBe("not stated by the writer");
  }
}

describe("readiness readback across Stage and Experience packs (#140)", () => {
  it("every written file declares the units readiness reports; exchange files ignore the display units, drawings follow them", async () => {
    const byDisplay: Record<string, Map<string, Uint8Array>> = {};
    for (const display of ["metric", "imperial"] as const) {
      await setDisplay(display);
      const all = new Map<string, Uint8Array>();
      for (const [kind, options] of [["stage", {}], ["bim", {}], ["previs", {}], ["engine", { target: "godot4" }]] as const) {
        const id = await exportAndWrite(kind, options);
        const { r, files } = await written(id);
        expect(r.status, kind).toBe("succeeded");
        expect(r.units.display).toBe(display);
        for (const f of r.files) {
          expect(f.units, f.path).not.toBe("not stated by the writer");
          await assertDeclares(f.path, f.units, files.get(f.path)!, display);
          all.set(`${kind}:${f.path}`, files.get(f.path)!);
        }
        // Every Experience pack is present in every kind.
        for (const p of ["experience/plan.json", "experience/stand-drawing.pdf", "experience/graphics-schedule.csv", "experience/visitor-route.csv", "experience/power-av-schedule.csv"])
          expect(r.files.map((f) => f.path), `${kind} ${p}`).toContain(p);
      }
      byDisplay[display] = all;
    }
    // The display preference changes drawings only. Exchange files and schedules stay byte-identical,
    // except the stated source revision, which the display switch itself advanced.
    for (const [key, metric] of byDisplay.metric) {
      const imperial = byDisplay.imperial.get(key)!;
      const path = key.split(":")[1];
      if (!EXCHANGE.test(path)) continue;
      const strip = (t: string) => t.replace(/scene revision \d+|revision \d+|"revision":\s*\d+/g, "revision R");
      // MVR UUIDs are minted per write; compare the scene description without them.
      const gsd = (b: Uint8Array) => readMvr(b).xml.replace(/uuid="[^"]*"/g, 'uuid=""');
      if (path.endsWith(".glb")) {
        const a = glbParts(metric), b = glbParts(imperial);
        expect(strip(b.json), key).toBe(strip(a.json));
        expect(b.bin, key).toEqual(a.bin);
      }
      else if (path.endsWith(".mvr")) expect(gsd(imperial), key).toBe(gsd(metric));
      else if (path === "package-info.json") {
        // It also states the units of the drawings, and the digest of a snapshot that holds the preference.
        const info = (b: Uint8Array) => { const i = JSON.parse(text(b)); return { ...i, source: { ...i.source, sceneRevision: 0, snapshotSha256: "" }, files: i.files.filter((f: { path: string }) => EXCHANGE.test(f.path)) }; };
        expect(info(imperial), key).toEqual(info(metric));
      }
      else expect(strip(text(imperial)), key).toBe(strip(text(metric)));
    }
  }, 20_000); // Writes and reads back whole packages (~2.3 s locally); CI runners have exceeded the 5 s default.

  it("keeps the default and flat MVR separate, both in millimetres, with the generated proxy visual only", async () => {
    const nestedId = await exportAndWrite("stage");
    const flatId = await exportAndWrite("stage", { mvrHierarchy: "flat" });
    const nested = await written(nestedId), flat = await written(flatId);
    expect(nested.r.destination.options).toEqual({});
    expect(flat.r.destination.options).toEqual({ mvrHierarchy: "flat" });
    for (const pkg of [nested, flat]) {
      const rig = pkg.r.files.find((f) => f.path === "stage/rig.mvr")!;
      expect(rig).toMatchObject({ units: "millimetres, Z up", fidelity: "visual_only", state: "ready" });
      expect(pkg.r.objects.proxies.map((p) => p.id)).toEqual(["chair"]);
      expect(pkg.r.assumptions).toContain("1 generated object is written as nominal bounding boxes marked visual only; no generated mesh is written");
    }
    const spotOf = (b: Uint8Array) => readMvr(b).fixtures.find((f) => f.name === "Spot")!.matrix;
    const objects = new Map(scene.objects.map((o) => [o.id, o]));
    const spot = objects.get("spot")!, truss = objects.get("truss")!;
    // Default: local to the truss. Flat: world, at layer root.
    expect(spotOf(nested.files.get("stage/rig.mvr")!)).toEqual(parseMatrix(mvrMatrix(spot, truss)));
    expect(spotOf(flat.files.get("stage/rig.mvr")!)).toEqual(parseMatrix(mvrMatrix(spot)));
    expect(spotOf(flat.files.get("stage/rig.mvr")!)).not.toEqual(spotOf(nested.files.get("stage/rig.mvr")!));
    // The option changes the rig only, and the package details that name it: every other file is identical.
    expect(JSON.parse(text(flat.files.get("package-info.json")!)).package.settings).toEqual({ mvrHierarchy: "flat" });
    for (const [path, bytes] of nested.files) if (path !== "stage/rig.mvr" && path !== "package-info.json") expect(flat.files.get(path), path).toEqual(bytes);
  });

  it("reports Experience files pending before writing, ready after, and expired once the stored file is gone", async () => {
    const id = await startExport("stage");
    const pending = await readiness(id);
    const av = () => pending.files.find((f) => f.path === "experience/power-av-schedule.csv")!;
    expect(av()).toMatchObject({ state: "pending", units: "metres and watts" });
    expect(pending.ready).toBe(false);
    expect((await requestAs(user, `/api/exports/${id}/files/experience/power-av-schedule.csv`)).status).not.toBe(200);

    await handleQueueBatch(batch(sent.map((m) => m.body)), env);
    const ready = await readiness(id);
    expect(ready.ready).toBe(true);
    expect(ready.files.filter((f) => f.path.startsWith("experience/")).every((f) => f.state === "ready")).toBe(true);

    await env.BUCKET.delete(`users/${user.id}/exports/${id}/experience/power-av-schedule.csv`);
    const expired = await readiness(id);
    expect(expired.files.find((f) => f.path === "experience/power-av-schedule.csv")).toMatchObject({ state: "expired", units: "metres and watts" });
    expect(expired.files.filter((f) => f.path.startsWith("experience/") && f.state === "ready")).toHaveLength(4);
    expect(expired.ready).toBe(false);
    expect(expired.blockers).toEqual(["1 written file is no longer stored (link expired)."]);
    expect((await requestAs(user, `/api/exports/${id}/files/experience/power-av-schedule.csv`)).status).toBe(404);
  });
});
