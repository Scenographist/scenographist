/**
 * #140 package readiness after a failed download. One owner generates package
 * A, edits the live scene, creates package B, then comes back to A: its
 * readiness, its stored manifest and the ZIP obtained after an interrupted
 * read or an expired link must all still be A's, never B's.
 *
 * Fixture: a plinth with independently known dimensions (1.2 × 0.6 × 0.9 m at
 * x −2) and a generated mesh (the visual proxy). Between A and B the plinth is
 * resized and moved and the display units switch to imperial. Real entry
 * points only (POST exports, the queue consumer, readiness, status, archive),
 * against local, disposable D1 and R2.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:test";
import { providerGlb } from "./fixtures/provider-assets";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { writeScene } from "../services/scene";
import { defaultArchSettings } from "../../shared/lens/arch/schema";
import type { Scene, SceneObjectInput } from "../../shared/scene";
import { handleQueueBatch, type QueueBody } from "../queue";
import type { PackageReadiness } from "../services/export/readiness";

const base = (id: string, over: Partial<SceneObjectInput> = {}): SceneObjectInput => ({
  id, parentId: null, name: id, group: "set", role: "platform", kind: "box", params: {},
  position: { x: 0, y: 0.5, z: 0 }, size: { width: 1, height: 1, depth: 1 }, rotation: { x: 0, y: 0, z: 0 },
  status: "draft", asset: null, material: null, notes: null, visible: true, locked: false, ...over,
});
/** Known before any export runs; nothing below derives them from Scenographist output. */
const PLINTH_A = { position: { x: -2, y: 0.3, z: 0 }, size: { width: 1.2, height: 0.6, depth: 0.9 } };
const PLINTH_B = { position: { x: -3, y: 0.4, z: 1 }, size: { width: 2, height: 0.8, depth: 0.9 } };
const MESH = providerGlb();

let user: TestUser, scene: Scene, sent: QueueBody[];
const meshKey = () => `users/${user.id}/models/job-1.glb`;
const reload = async () => (scene = (await (await requestAs(user, `/api/scenes/${scene.id}`)).json()) as Scene);

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("reopen-retry@example.test");
  const p = await requestAs(user, "/api/projects", json("POST", { title: "Reopen", category: "stage-design", chatType: "concept" }));
  const projectId = ((await p.json()) as { id: string }).id;
  scene = (await (await requestAs(user, `/api/projects/${projectId}/scenes`, json("POST", { title: "Reopen fixture" }))).json()) as Scene;
  const added = await requestAs(user, `/api/scenes/${scene.id}/ops`, json("POST", {
    baseRevision: scene.revision, ops: [{ type: "add", object: base("plinth", { name: "Plinth", ...PLINTH_A }) }],
  }));
  expect(added.status).toBe(200);
  await env.BUCKET.put(meshKey(), MESH);
  const generated = await writeScene(env, user.id, scene.id,
    { baseRevision: scene.revision + 1, ops: [{ type: "add", object: base("chair", { name: "Chair", group: "props", position: { x: 2, y: 0.5, z: 0 }, asset: meshKey() }) }] },
    "test", "generated asset");
  expect(generated.status).toBe(200);
  await reload();
  sent = [];
  vi.spyOn(env.GENERATION_QUEUE as unknown as Queue<QueueBody>, "sendBatch").mockImplementation(async (messages) => {
    sent.push(...[...messages].map((m) => (m as { body: QueueBody }).body));
    return {} as QueueSendBatchResponse;
  });
});
afterEach(() => vi.restoreAllMocks());

function batch(bodies: QueueBody[]) {
  const messages = bodies.map((body, i) => ({ id: `m${i}`, timestamp: new Date(), body, attempts: 1, ack() {}, retry() {} }));
  return { queue: "scenographist-generation", messages, ackAll() {}, retryAll() {} } as unknown as MessageBatch<QueueBody>;
}
async function exportAndWrite(options: object) {
  sent = [];
  const res = await requestAs(user, `/api/scenes/${scene.id}/exports`, json("POST", { kind: "engine", options }));
  expect(res.status).toBe(202);
  const id = ((await res.json()) as { id: string }).id;
  await handleQueueBatch(batch(sent), env);
  return id;
}
type Status = { status: string; options: Record<string, unknown>; files: { path: string; fidelity: string; status: string }[] };
const status = async (id: string) => (await (await requestAs(user, `/api/exports/${id}`)).json()) as Status;
const readiness = async (id: string) => (await (await requestAs(user, `/api/exports/${id}/readiness`)).json()) as PackageReadiness;
const stored = async (id: string) => {
  const out = new Map<string, Uint8Array>();
  for (const o of (await env.BUCKET.list({ prefix: `users/${user.id}/exports/${id}/` })).objects)
    out.set(o.key.slice(`users/${user.id}/exports/${id}/`.length), new Uint8Array(await (await env.BUCKET.get(o.key))!.arrayBuffer()));
  return out;
};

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
type EngineManifest = {
  scene: { id: string; revision: number }; engine: string; units: string; upAxis: string;
  objects: { id: string; fidelity: string; position_m: { x: number; y: number; z: number }; size_m: { width: number; height: number; depth: number }; mesh: string | null }[];
};
const manifestOf = (bytes: Uint8Array) => JSON.parse(new TextDecoder().decode(bytes)) as EngineManifest;

/** A, then a live edit, then B. Returns both ids and A's revision. */
async function aThenB() {
  const revisionA = scene.revision;
  const a = await exportAndWrite({ target: "godot4" });
  const edited = await requestAs(user, `/api/scenes/${scene.id}/ops`, json("POST", {
    baseRevision: scene.revision,
    ops: [
      { type: "move", id: "plinth", position: PLINTH_B.position },
      { type: "resize", id: "plinth", size: PLINTH_B.size },
      { type: "set scene setting", key: "lens-arch", value: { ...defaultArchSettings, units: "imperial" } },
    ],
  }));
  expect(edited.status).toBe(200);
  await reload();
  expect(scene.revision).toBeGreaterThan(revisionA);
  const b = await exportAndWrite({ target: "ue5" });
  return { a, b, revisionA, revisionB: scene.revision };
}

describe("reopening package A after the live scene moved on and B was created (#140)", () => {
  it("A's readiness, stored manifest and retried ZIP agree with A, and never with B", async () => {
    const { a, b, revisionA, revisionB } = await aThenB();
    const storedA = await stored(a), storedB = await stored(b);
    // The edit really changed what B wrote, so a substitution would be visible.
    expect(storedA.get("engine/manifest.json")).not.toEqual(storedB.get("engine/manifest.json"));
    const manifestA = manifestOf(storedA.get("engine/manifest.json")!);
    expect(manifestA.scene.revision).toBe(revisionA);
    expect(manifestA.engine).toBe("godot4");
    expect(manifestA).toMatchObject({ units: "metres", upAxis: "Y" });
    const plinthA = manifestA.objects.find((o) => o.id === "plinth")!;
    expect(plinthA).toMatchObject({ fidelity: "exact", position_m: PLINTH_A.position, size_m: PLINTH_A.size });
    expect(manifestA.objects.find((o) => o.id === "chair")).toMatchObject({ fidelity: "visual_only", mesh: "models/chair.glb" });
    expect(manifestOf(storedB.get("engine/manifest.json")!).objects.find((o) => o.id === "plinth")).toMatchObject({ position_m: PLINTH_B.position, size_m: PLINTH_B.size });

    // Reopened A: every displayed field is A's frozen snapshot, not the live scene.
    const r = await readiness(a);
    const statusA = await status(a);
    expect(r.source).toEqual({ sceneId: scene.id, sceneTitle: "Reopen fixture", revision: revisionA, take: null });
    expect(r.source.revision).not.toBe(revisionB);
    expect(r.destination).toMatchObject({ pack: "engine", target: "godot4", options: {} });
    expect(statusA.options).toEqual({ target: "godot4" });
    expect(r.units).toEqual({ scene: "metres, Y up", display: "metric" });
    expect(r.counts).toEqual({
      files: statusA.files.length,
      exact: statusA.files.filter((f) => f.fidelity === "exact").length,
      visualOnly: statusA.files.filter((f) => f.fidelity === "visual_only").length,
      ready: statusA.files.length, expired: 0, failed: 0, cancelled: 0, pending: 0,
    });
    expect(r.objects).toMatchObject({ drawn: manifestA.objects.length, exact: manifestA.objects.filter((o) => o.fidelity === "exact").length });
    expect(r.objects.proxies).toEqual([{ id: "chair", name: "Chair", reason: "generated mesh: visual proxy, never exact" }]);
    expect(r.files.find((f) => f.path === "models/chair.glb")).toMatchObject({ fidelity: "visual_only", state: "ready" });
    expect(r.ready).toBe(true);
    expect(r.blockers).toEqual([]);
    // B reports its own revision and display units, so the two cannot be confused.
    const rb = await readiness(b);
    expect(rb.source.revision).toBe(revisionB);
    expect(rb.units.display).toBe("imperial");
    expect(rb.destination.target).toBe("ue5");

    // An interrupted read of A, then a retry.
    const first = await requestAs(user, `/api/exports/${a}/archive`);
    expect(first.status).toBe(200);
    const declared = Number(first.headers.get("Content-Length"));
    const reader = first.body!.getReader();
    expect((await reader.read()).value!.byteLength).toBeLessThan(declared);
    await reader.cancel();
    const retry = await requestAs(user, `/api/exports/${a}/archive`);
    expect(retry.status).toBe(200);
    expect(retry.headers.get("Content-Disposition")).toContain(a);
    const zip = new Uint8Array(await retry.arrayBuffer());
    expect(zip.byteLength).toBe(declared);
    const entries = unzip(zip);
    // Exactly A's stored files, byte for byte; the same paths in B hold other bytes.
    expect([...entries.keys()].sort()).toEqual([...storedA.keys()].sort());
    for (const [path, bytes] of storedA) expect(entries.get(path)).toEqual(bytes);
    expect(entries.get("engine/manifest.json")).not.toEqual(storedB.get("engine/manifest.json"));
    expect(entries.get("models/chair.glb")).toEqual(MESH);
    // What the retried archive holds is what readiness displayed.
    const zipped = manifestOf(entries.get("engine/manifest.json")!);
    expect(zipped.scene.revision).toBe(r.source.revision);
    expect(zipped.engine).toBe(r.destination.target);
    expect(zipped.objects.find((o) => o.id === "plinth")!.size_m).toEqual(PLINTH_A.size);
    expect(zipped.objects.filter((o) => o.fidelity === "visual_only").map((o) => o.id)).toEqual(r.objects.proxies.map((p) => p.id));
    expect(r.files.map((f) => f.path).sort()).toEqual([...entries.keys()].sort());
  });

  it("an expired file in A reads expired, the download breaks off at that file, and B's copy is never used instead", async () => {
    const { a, b } = await aThenB();
    const storedB = await stored(b);
    // A's generated mesh is no longer stored; B still holds a file at the same path.
    await env.BUCKET.delete(`users/${user.id}/exports/${a}/models/chair.glb`);
    expect(storedB.get("models/chair.glb")).toEqual(MESH);

    const r = await readiness(a);
    expect(r.ready).toBe(false);
    expect(r.counts.expired).toBe(1);
    expect(r.files.find((f) => f.path === "models/chair.glb")).toMatchObject({ state: "expired", fidelity: "visual_only" });
    expect(r.blockers).toEqual(["1 written file is no longer stored (link expired)."]);
    // The single-file link agrees.
    expect((await requestAs(user, `/api/exports/${a}/files/models/chair.glb`)).status).toBe(404);

    // The archive preflight checks metadata only (#260), so it cannot see the
    // gap; readiness is the check the Export dialog makes before it starts the
    // native download, and it names the file.
    const head = await requestAs(user, `/api/exports/${a}/archive`, { method: "HEAD" });
    expect(head.status).toBe(200);
    // A download started anyway is cut short at A's missing file and says so;
    // it never fills the gap from B, whose file at that path is still stored.
    for (let attempt = 0; attempt < 2; attempt++) {
      const get = await requestAs(user, `/api/exports/${a}/archive`);
      expect(get.headers.get("Content-Disposition")).toContain(a);
      const declared = Number(get.headers.get("Content-Length"));
      const reader = get.body!.getReader();
      const parts: Uint8Array[] = [];
      const failure = await (async () => {
        try {
          for (;;) { const c = await reader.read(); if (c.done) return null; parts.push(c.value); }
        } catch (error) { return String(error); }
      })();
      expect(failure).toMatch(/models\/chair\.glb is no longer stored/);
      const received = parts.reduce((n, p) => n + p.byteLength, 0);
      expect(received).toBeLessThan(declared);
      expect(() => unzip(Uint8Array.from(parts.flatMap((p) => [...p])))).toThrow(/incomplete/);
    }
    // B is untouched and still downloads whole.
    const zipB = unzip(new Uint8Array(await (await requestAs(user, `/api/exports/${b}/archive`)).arrayBuffer()));
    expect([...zipB.keys()].sort()).toEqual([...storedB.keys()].sort());
    for (const [path, bytes] of storedB) expect(zipB.get(path)).toEqual(bytes);
  });
});
