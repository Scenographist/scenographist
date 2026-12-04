import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import { env } from "cloudflare:test";
import { resetDatabase, registerUser, request, requestAs, json, type TestUser } from "./helpers";
import { writeScene } from "../services/scene";
import type { Scene, SceneObjectInput } from "../../shared/scene";
import { handleQueueBatch, type QueueBody } from "../queue";
import { planPackage, blockoutWarning } from "../services/export/manifest";
import { registerFileContributor } from "../services/export/registry";
import { parseCsv } from "../services/export/csv";
import { readGlbJson } from "../services/export/glb";
import { writeIfc, ifcGuid } from "../services/export/ifc";
import { writeDxf } from "../services/export/dxf";
import { SCHEDULE_HEADER } from "../services/export/contributors";
import { EXPORT_TARGETS } from "../services/export/targets";

const object = (id: string, x: number, extra: Partial<SceneObjectInput> = {}): SceneObjectInput => ({
  id,
  parentId: null,
  name: `Object ${id}`,
  group: "set",
  role: "platform",
  kind: "box",
  params: {},
  position: { x, y: 0.5, z: 0 },
  size: { width: 1, height: 1, depth: 2 },
  rotation: { x: 0, y: 0, z: 0 },
  status: "draft",
  asset: null,
  material: null,
  notes: null,
  visible: true,
  locked: false,
  ...extra,
});

let user: TestUser, other: TestUser, scene: Scene;
let sent: { body: QueueBody }[];

async function current() {
  return (await (await requestAs(user, `/api/scenes/${scene.id}`)).json()) as Scene;
}

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("export@example.test");
  other = await registerUser("other-export@example.test");
  const p = await requestAs(
    user,
    "/api/projects",
    json("POST", { title: "Orbital Opera", category: "stage-design", chatType: "concept" }),
  );
  const projectId = ((await p.json()) as { id: string }).id;
  const s = await requestAs(user, `/api/projects/${projectId}/scenes`, json("POST", { title: "Main stage" }));
  scene = (await s.json()) as Scene;
  // Two drawn, exact boxes: one still blockout.
  let res = await requestAs(
    user,
    `/api/scenes/${scene.id}/ops`,
    json("POST", {
      baseRevision: 0,
      ops: [
        { type: "add", object: object("riser", -4, { status: "blockout" }) },
        { type: "add", object: object("wall", 0, { name: 'Back wall, "upstage"' }) },
      ],
    }),
  );
  expect(res.status).toBe(200);
  // One generated object with a stored mesh: visual only.
  const key = `users/${user.id}/models/job-1.glb`;
  await env.BUCKET.put(key, new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 12, 0, 0, 0]));
  res = await writeScene(
    env,
    user.id,
    scene.id,
    { baseRevision: 1, ops: [{ type: "add", object: object("chair", 4, { group: "props", asset: key }) }] },
    "test",
    "generated asset",
  );
  expect(res.status).toBe(200);
  scene = await current();
  sent = [];
  vi.spyOn(env.GENERATION_QUEUE as unknown as Queue<QueueBody>, "sendBatch").mockImplementation(
    async (messages) => {
      sent.push(...([...messages] as { body: QueueBody }[]));
      return {} as QueueSendBatchResponse;
    },
  );
});
afterEach(() => vi.restoreAllMocks());

type FakeBatch = { messages: (Message<QueueBody> & { acked: boolean; retried: boolean })[] } & MessageBatch<QueueBody>;
function batch(bodies: QueueBody[], attempts = 1): FakeBatch {
  const messages = bodies.map((body, i) => ({
    id: `m${i}`,
    timestamp: new Date(),
    body,
    attempts,
    acked: false,
    retried: false,
    ack() { this.acked = true; },
    retry() { this.retried = true; },
  }));
  return { queue: "scenographist-generation", messages, ackAll() {}, retryAll() {} } as unknown as FakeBatch;
}

async function createPackage(kind: string, options: object = {}) {
  const res = await requestAs(user, `/api/scenes/${scene.id}/exports`, json("POST", { kind, options }));
  expect(res.status).toBe(202);
  return ((await res.json()) as { id: string }).id;
}

async function status(id: string, as = user) {
  return requestAs(as, `/api/exports/${id}`);
}

describe("export plan", () => {
  it("returns the file tree with fidelity per file and writes nothing", async () => {
    const res = await requestAs(user, `/api/scenes/${scene.id}/exports/plan`, json("POST", { kind: "bim" }));
    expect(res.status).toBe(200);
    const plan = (await res.json()) as { files: { path: string; fidelity: string; estimatedBytes: number }[]; warnings: string[]; targets: { status: string }[] };
    expect(plan.files.map((f) => f.path)).toEqual(["bim/scene.dxf", "bim/scene.ifc", "bim/schedule.csv"]);
    // A generated object is drawn in every BIM file, so none is exact.
    expect(plan.files.every((f) => f.fidelity === "visual_only")).toBe(true);
    expect(plan.files.every((f) => f.estimatedBytes > 0)).toBe(true);
    expect(plan.warnings).toContain("1 object is still blockout and will export as grey boxes");
    expect(sent).toHaveLength(0);
    const { results } = await env.DB.prepare("SELECT id FROM export_packages").all();
    expect(results).toHaveLength(0);
  });

  it("labels a file exact only when every object drawn in it is exact", async () => {
    const exactOnly = { ...scene, objects: scene.objects.filter((o) => o.provenance === "exact") };
    const plan = planPackage(exactOnly, "bim", {});
    expect(plan.files.every((f) => f.fidelity === "exact")).toBe(true);
    const previs = planPackage(scene, "previs", { models: { sizes: { chair: 12 } } });
    expect(Object.fromEntries(previs.files.map((f) => [f.path, f.fidelity]))).toEqual({
      "models/chair.glb": "visual_only",
      "previs/assets.usda": "visual_only",
      "previs/layout.usda": "visual_only",
      "previs/scene.usda": "visual_only",
    });
  });

  it("counts blockout objects in the warning", () => {
    const three = {
      ...scene,
      objects: scene.objects.map((o) => ({ ...o, status: "blockout" as const })),
    };
    expect(blockoutWarning(three)).toBe("3 objects are still blockout and will export as grey boxes");
  });

  it("lists only Built in targets in the tree and gives every other target a reason", async () => {
    for (const kind of ["previs", "stage", "engine", "bim"]) {
      const res = await requestAs(user, `/api/scenes/${scene.id}/exports/plan`, json("POST", { kind }));
      const plan = (await res.json()) as { files: { writer: string }[]; targets: { status: string; writers?: string[]; reason?: string }[] };
      const builtIn = new Set(plan.targets.filter((t) => t.status === "Built in").flatMap((t) => t.writers ?? []));
      for (const f of plan.files) expect(builtIn.has(f.writer)).toBe(true);
      for (const t of plan.targets.filter((t) => t.status !== "Built in")) expect(t.reason).toBeTruthy();
    }
    expect(new Set(EXPORT_TARGETS.map((t) => t.status))).toEqual(new Set(["Built in", "Soon", "Desktop only"]));
  });

  it("refuses another user's scene, unknown fields and anonymous callers", async () => {
    expect((await requestAs(other, `/api/scenes/${scene.id}/exports/plan`, json("POST", { kind: "bim" }))).status).toBe(404);
    expect((await requestAs(other, `/api/scenes/${scene.id}/exports`, json("POST", { kind: "bim" }))).status).toBe(404);
    expect((await requestAs(user, `/api/scenes/${scene.id}/exports/plan`, json("POST", { kind: "bim", provenance: "exact" }))).status).toBe(400);
    expect((await requestAs(user, `/api/scenes/${scene.id}/exports/plan`, json("POST", { kind: "dwg" }))).status).toBe(400);
    expect((await request(`/api/scenes/${scene.id}/exports/plan`, json("POST", { kind: "bim" }))).status).toBe(401);
  });
});

describe("export jobs", () => {
  it("writes one planned file per message and the final message marks the package", async () => {
    const planRes = await requestAs(user, `/api/scenes/${scene.id}/exports/plan`, json("POST", { kind: "engine", options: { target: "ue5" } }));
    const plan = (await planRes.json()) as { files: { path: string }[] };
    const id = await createPackage("engine", { target: "ue5" });
    expect(sent).toHaveLength(plan.files.length + 1);
    expect(sent.at(-1)!.body).toMatchObject({ kind: "export", final: true });
    let s = (await (await status(id)).json()) as { status: string };
    expect(s.status).toBe("queued");

    // Final message before the files: waits.
    const early = batch([sent.at(-1)!.body]);
    await handleQueueBatch(early, env);
    expect(early.messages[0].retried).toBe(true);

    const files = batch(sent.slice(0, -1).map((m) => m.body));
    await handleQueueBatch(files, env);
    expect(files.messages.every((m) => m.acked)).toBe(true);
    const final = batch([sent.at(-1)!.body]);
    await handleQueueBatch(final, env);
    expect(final.messages[0].acked).toBe(true);

    const done = (await (await status(id)).json()) as { status: string; files: { path: string; status: string; url: string; sizeBytes: number }[] };
    expect(done.status).toBe("succeeded");
    expect(done.files.map((f) => f.path)).toEqual(plan.files.map((f) => f.path));
    const listed = await env.BUCKET.list({ prefix: `users/${user.id}/exports/${id}/` });
    expect(listed.objects.map((o) => o.key.split(`${id}/`)[1]).sort()).toEqual(plan.files.map((f) => f.path).sort());

    // Read the outputs back.
    const manifest = await (await requestAs(user, `/api/exports/${id}/files/engine/manifest.json`)).json() as {
      engine: string; units: string; objects: { id: string; size_m: { width: number }; fidelity: string; mesh: string | null }[];
    };
    expect(manifest.engine).toBe("ue5");
    expect(manifest.units).toBe("metres");
    expect(manifest.objects).toHaveLength(3);
    expect(manifest.objects.find((o) => o.id === "chair")).toMatchObject({ fidelity: "visual_only", mesh: "models/chair.glb" });
    expect(manifest.objects[0].size_m.width).toBe(1);
    const glb = new Uint8Array(await (await requestAs(user, `/api/exports/${id}/files/engine/scene.glb`)).arrayBuffer());
    const gltf = readGlbJson(glb);
    expect(gltf.nodes).toHaveLength(3);
    expect(gltf.nodes.find((n: { extras: { id: string } }) => n.extras.id === "wall").scale).toEqual([1, 1, 2]);
    expect(gltf.extras.units).toBe("metres");
    const copied = new Uint8Array(await (await requestAs(user, `/api/exports/${id}/files/models/chair.glb`)).arrayBuffer());
    expect(copied.byteLength).toBe(12);
    // No generation job was created.
    const jobs = await env.DB.prepare("SELECT COUNT(*) AS n FROM generation_jobs").first<{ n: number }>();
    expect(jobs!.n).toBe(0);
  });

  it("parses the schedule CSV back with one row per object in metres", async () => {
    const id = await createPackage("bim");
    await handleQueueBatch(batch(sent.map((m) => m.body)), env);
    expect(((await (await status(id)).json()) as { status: string }).status).toBe("succeeded");
    const csv = await (await requestAs(user, `/api/exports/${id}/files/bim/schedule.csv`)).text();
    const rows = parseCsv(csv);
    expect(rows[0]).toEqual(SCHEDULE_HEADER);
    expect(rows.slice(1)).toHaveLength(3);
    const wall = rows.find((r) => r[2] === "wall")!;
    expect(wall[3]).toBe('Back wall, "upstage"');
    expect(Number(wall[SCHEDULE_HEADER.indexOf("depth_m")])).toBe(2);
    const ifc = new TextDecoder().decode(await (await requestAs(user, `/api/exports/${id}/files/bim/scene.ifc`)).arrayBuffer());
    expect(ifc.match(/IFCBUILDINGELEMENTPROXY\(/g)).toHaveLength(3);
    expect(ifc).toContain("(visual only)");
    expect(ifc).toContain(".METRE.");
    const dxf = new TextDecoder().decode(await (await requestAs(user, `/api/exports/${id}/files/bim/scene.dxf`)).arrayBuffer());
    expect(dxf.match(/\n3DFACE\n/g)).toHaveLength(18);
    expect(dxf).toContain("VISUAL_ONLY");
  });

  it("marks a failing file and the package failed and leaves generation_jobs untouched", async () => {
    await env.DB.prepare(
      "INSERT INTO generation_jobs (id, user_id, mode, prompt, status) VALUES ('job-x', ?, '3D', 'a chair', 'running')",
    ).bind(user.id).run();
    const id = await createPackage("previs");
    // The stored mesh disappears between planning and writing.
    await env.BUCKET.delete(`users/${user.id}/models/job-1.glb`);
    await handleQueueBatch(batch(sent.map((m) => m.body)), env);
    const s = (await (await status(id)).json()) as { status: string; error: string; files: { path: string; status: string; error: string | null }[] };
    expect(s.status).toBe("failed");
    expect(s.error).toMatch(/1 of 4 files could not be written/);
    expect(s.files.find((f) => f.path === "models/chair.glb")).toMatchObject({ status: "failed" });
    expect(s.files.find((f) => f.path === "models/chair.glb")!.error).toMatch(/stored mesh for Object chair is missing/);
    const job = await env.DB.prepare("SELECT status, error FROM generation_jobs WHERE id = 'job-x'").first();
    expect(job).toEqual({ status: "running", error: null });
  });

  it("keeps packages and files private to their owner", async () => {
    const id = await createPackage("stage");
    await handleQueueBatch(batch(sent.map((m) => m.body)), env);
    expect((await status(id, other)).status).toBe(404);
    expect((await requestAs(other, `/api/exports/${id}/files/stage/layout.dxf`)).status).toBe(404);
    expect((await requestAs(user, `/api/exports/${id}/files/stage/layout.dxf`)).status).toBe(200);
    expect((await requestAs(user, `/api/exports/${id}/files/stage/missing.dxf`)).status).toBe(404);
  });

  it("still starts a generation job for a message without kind", async () => {
    await env.DB.prepare(
      "INSERT INTO generation_jobs (id, user_id, mode, prompt, status) VALUES ('job-g', ?, '3D', 'a chair', 'queued')",
    ).bind(user.id).run();
    // No MESHY_API_KEY in tests: the generation path is taken and, on the final
    // attempt, records its own failure on the job row.
    const b = batch([{ jobId: "job-g", userId: user.id, prompt: "a chair" }], 3);
    await handleQueueBatch(b, env);
    const job = await env.DB.prepare("SELECT status, error FROM generation_jobs WHERE id = 'job-g'").first();
    expect(job).toEqual({ status: "failed", error: "Could not start 3D generation" });
    expect(b.messages[0].acked).toBe(true);
  });
});

describe("writers", () => {
  it("lists a contributor's files only in its packs", () => {
    registerFileContributor({
      id: "test-contributor",
      packs: ["previs"],
      plan: () => [{ path: "test/x.txt", writer: "test-contributor", estimatedBytes: 1, fidelity: "exact" }],
      write: async () => "x",
    });
    // Not a Built in target, so it does not appear in any tree.
    expect(planPackage(scene, "previs", { models: { sizes: {} } }).files.some((f) => f.path === "test/x.txt")).toBe(false);
  });

  it("writes rotated boxes at their measured size", () => {
    const rotated = {
      ...scene,
      objects: [{ ...scene.objects[0], size: { width: 4, height: 1, depth: 2 }, rotation: { x: 0, y: 90, z: 0 } }],
    };
    const dxf = writeDxf(rotated);
    const xs: number[] = [];
    const lines = dxf.split("\n");
    for (let i = 0; i < lines.length - 1; i++)
      if (["10", "11", "12", "13"].includes(lines[i])) xs.push(Number(lines[i + 1]));
    // Rotated 90° about Y, the 4 m width lies along Z, so X spans the 2 m depth.
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(2, 6);
    expect(writeIfc(rotated)).toContain("IFCRECTANGLEPROFILEDEF(.AREA.,$,");
    expect(ifcGuid("a")).toHaveLength(22);
    expect(ifcGuid("a")).not.toBe(ifcGuid("b"));
  });
});
