import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import { env } from "cloudflare:test";
import { providerGlb } from "./fixtures/provider-assets";
import { resetDatabase, registerUser, request, requestAs, json, type TestUser } from "./helpers";
import { writeScene } from "../services/scene";
import type { Scene, SceneObjectInput } from "../../shared/scene";
import { handleQueueBatch, type QueueBody } from "../queue";
import { planPackage, blockoutWarning, loadExtras, uncheckedCopies } from "../services/export/manifest";
import { registerFileContributor, contributor, type ExportContext, type PackKind } from "../services/export/registry";
import { defaultWorldParams } from "../../shared/world";
import { readMvr } from "../../shared/export/mvr";
import { parseCsv } from "../services/export/csv";
import { readGlbJson } from "../services/export/glb";
import { writeIfc, ifcGuid } from "../services/export/ifc";
import { writeDxf } from "../services/export/dxf";
import { SCHEDULE_HEADER } from "../services/export/contributors";
import { EXPORT_TARGETS } from "../services/export/targets";
import { writeSchedule } from "../services/export/contributors";
import { exportScene, drawingOptions } from "../services/export/options";
import { crc32, zipSize, zipStream, ZipEntryNameError } from "../lib/zip";
import { fileStem } from "../services/export/paths";
import { unzipSync } from "fflate";
import { PDFDocument } from "pdf-lib";
import { stagePlanPdf, stagePlanShapes } from "../../shared/export/plans";
import { layout } from "../../shared/export/drawing";
import { packGlb } from "../../shared/export/box-glb";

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
      baseRevision: scene.revision,
      ops: [
        { type: "add", object: object("riser", -4, { status: "blockout" }) },
        { type: "add", object: object("wall", 0, { name: 'Back wall, "upstage"' }) },
      ],
    }),
  );
  expect(res.status).toBe(200);
  // One generated object with a stored mesh: visual only.
  const key = `users/${user.id}/models/job-1.glb`;
  await env.BUCKET.put(key, providerGlb());
  res = await writeScene(
    env,
    user.id,
    scene.id,
    { baseRevision: scene.revision + 1, ops: [{ type: "add", object: object("chair", 4, { group: "props", asset: key }) }] },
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
  it('refuses dimensions below the IFC resolution before queuing, without changing the scene',async()=>{
    const added=await requestAs(user,`/api/scenes/${scene.id}/ops`,json('POST',{baseRevision:scene.revision,ops:[{type:'add',object:object('tiny',8,{size:{width:1e-9,depth:1,height:1}})}]}));
    expect(added.status).toBe(200);const before=await current();
    for(const path of ['exports/plan','exports']) {
      const response=await requestAs(user,`/api/scenes/${scene.id}/${path}`,json('POST',{kind:'bim'}));
      expect(response.status).toBe(400);expect(await response.text()).toContain('one micrometre');
    }
    expect(sent).toHaveLength(0);expect(await current()).toEqual(before);
  });
  it("returns the file tree with fidelity per file and writes nothing", async () => {
    const res = await requestAs(user, `/api/scenes/${scene.id}/exports/plan`, json("POST", { kind: "bim" }));
    expect(res.status).toBe(200);
    const plan = (await res.json()) as { files: { path: string; fidelity: string; estimatedBytes: number }[]; warnings: string[]; targets: { status: string }[] };
    expect(plan.files.map((f) => f.path)).toEqual(["bim/scene.dxf", "bim/scene.ifc", "bim/schedule-map.json", "bim/schedule.csv", "package-info.json"]);
    // A generated object is drawn in every BIM file, so none is exact.
    expect(plan.files.every((f) => f.fidelity === "visual_only")).toBe(true);
    expect(plan.files.every((f) => f.estimatedBytes > 0)).toBe(true);
    expect(plan.warnings).toContain("1 object is still blockout; IFC uses supported authored parametric bodies or labelled bounding-box proxies.");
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
      "previs/plan.pdf": "visual_only",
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

describe("export from a take", () => {
  it("plans a take's snapshot and refuses a take of another scene", async () => {
    const take = await env.DB.prepare("SELECT id FROM takes WHERE scene_id = ? ORDER BY number LIMIT 1").bind(scene.id).first<{ id: string }>();
    // Take 1 was made when the scene was empty: the scene now has three objects.
    const res = await requestAs(user, `/api/scenes/${scene.id}/exports/plan`, json("POST", { kind: "bim", options: { takeId: take!.id } }));
    expect(res.status).toBe(200);
    expect(((await res.json()) as { warnings: string[] }).warnings).toContain("The scene has no visible objects");
    const bad = await requestAs(other, `/api/scenes/${scene.id}/exports/plan`, json("POST", { kind: "bim", options: { takeId: take!.id } }));
    expect(bad.status).toBe(404);
    expect((await requestAs(user, `/api/scenes/${scene.id}/exports/plan`, json("POST", { kind: "bim", options: { takeId: "take-nope" } }))).status).toBe(404);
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
    // The scene moves to the Handed off stage on the dashboard (#13).
    expect(await env.DB.prepare("SELECT stage FROM scenes WHERE id = ?").bind(scene.id).first("stage")).toBe("handed_off");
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
    expect(copied).toEqual(providerGlb());
    // No generation job was created.
    const jobs = await env.DB.prepare("SELECT COUNT(*) AS n FROM generation_jobs").first<{ n: number }>();
    expect(jobs!.n).toBe(0);
  });

  it("parses the schedule CSV back with the Architecture lens grouping, in metres", async () => {
    const id = await createPackage("bim");
    await handleQueueBatch(batch(sent.map((m) => m.body)), env);
    expect(((await (await status(id)).json()) as { status: string }).status).toBe("succeeded");
    const csv = await (await requestAs(user, `/api/exports/${id}/files/bim/schedule.csv`)).text();
    const rows = parseCsv(csv);
    expect(rows[0]).toEqual(SCHEDULE_HEADER);
    expect(rows.slice(1).map((r) => r[0]).sort()).toEqual(['Back wall, "upstage"', "Object chair", "Object riser"]);
    const chair = rows.find((r) => r[0] === "Object chair")!;
    expect(Number(chair[SCHEDULE_HEADER.indexOf("Depth (m)")])).toBe(2);
    expect(chair[SCHEDULE_HEADER.indexOf("Provenance")]).toBe("visual only");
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
    expect(await env.DB.prepare("SELECT stage FROM scenes WHERE id = ?").bind(scene.id).first("stage")).not.toBe("handed_off");
    expect(s.error).toMatch(/1 of 6 files could not be written/);
    expect(s.files.find((f) => f.path === "models/chair.glb")).toMatchObject({ status: "failed" });
    expect(s.files.find((f) => f.path === "models/chair.glb")!.error).toMatch(/stored mesh for Object chair is missing/);
    const job = await env.DB.prepare("SELECT status, error FROM generation_jobs WHERE id = 'job-x'").first();
    expect(job).toEqual({ status: "running", error: null });
  });

  // #560: a package never reads as finished when a file in it points at something it does not hold.
  const picture = (width: number) => {
    const png = new Uint8Array(33), view = new DataView(png.buffer);
    [0x89504e47, 0x0d0a1a0a, 13, 0x49484452, width, 16].forEach((word, i) => view.setUint32(i * 4, word));
    return png;
  };
  const chair = (extra: object, bin = new Uint8Array(4)) => packGlb({ asset: { version: "2.0" }, buffers: [{ byteLength: bin.length }], ...extra }, bin);
  it.each([
    ["a texture beside the file", () => chair({ images: [{ uri: "wood.png" }] }), "it needs models/wood.png, which is not in this package"],
    ["a file named inside an extension", () => chair({ extensions: { VENDOR_sound: { clips: [{ uri: "../sound/creak.wav" }] } } }), "it needs sound/creak.wav, which is not in this package"],
    ["a texture on the network", () => chair({ images: [{ uri: "https://example.invalid/wood.png" }] }), "unsupported or unscoped dependency path"],
    ["a texture too large to decode", () => chair({ images: [{ bufferView: 0, mimeType: "image/png" }], bufferViews: [{ buffer: 0, byteLength: 33 }] }, picture(1_000_000)), "decoded size budget exceeded"],
    ["a damaged file", () => providerGlb().subarray(0, 60), "invalid GLB 2 header"],
  ])("holds a package whose mesh needs %s, and names it", async (_name, mesh, reason) => {
    await env.BUCKET.put(`users/${user.id}/models/job-1.glb`, mesh());
    const id = await createPackage("engine");
    await handleQueueBatch(batch(sent.map((m) => m.body)), env);
    const s = (await (await status(id)).json()) as { status: string; error: string; files: { path: string; status: string; error: string | null }[] };
    expect(s.status).toBe("failed");
    expect(s.error).toContain("Could not write models/chair.glb: ");
    expect(s.error).toContain(reason);
    expect(s.files.filter((f) => f.status === "failed").map((f) => f.path)).toEqual(["models/chair.glb"]);
    expect((await requestAs(user, `/api/exports/${id}/archive`)).status).toBe(409);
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
      "INSERT INTO generation_jobs (id, user_id, mode, prompt, status, provider) VALUES ('job-g', ?, '3D', 'a chair', 'queued', 'meshy')",
    ).bind(user.id).run();
    // No MESHY_API_KEY in tests: the generation path is taken and records its
    // own failure on the job row. Kind stays omitted; the stored provider is meshy.
    const b = batch([{ jobId: "job-g", userId: user.id, prompt: "a chair", provider: "meshy" }], 3);
    await handleQueueBatch(b, env);
    const job = await env.DB.prepare("SELECT status, error FROM generation_jobs WHERE id = 'job-g'").first();
    expect(job).toEqual({ status: "failed", error: "meshy generation is not configured" });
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

describe("lens writers and stored variants in packages", () => {
  const ff = { sensorFormat: "Full frame 3:2", sensorWidth: 36, sensorHeight: 24, focalLength: 50, focusDistance: 5, aperture: 2.8, aspect: "16:9" };
  const fixture = { type: "profile", mode: "1ch", channel: 1, universe: 1, address: 1, colour: "#ffffff", purpose: "Front", positionId: "lx1", offset: 2, focus: { x: 0, y: 0, z: 0 }, beamAngle: 26 };
  const exact = (id: string, over: object) => ({ ...object(id, 0), provenance: "exact" as const, ...over });
  let rich: Scene, ctx: ExportContext;
  beforeEach(async () => {
    const prefix = `users/${user.id}`;
    await env.BUCKET.put(`${prefix}/worlds/w/job-w/splat.spz`, new Uint8Array(40));
    await env.BUCKET.put(`${prefix}/models/job-1.fbx`, new Uint8Array(30));
    await env.BUCKET.put(`${prefix}/models/job-1.usdz`, new Uint8Array(20));
    await env.BUCKET.put(`${prefix}/models/job-1-lod1.glb`, new Uint8Array(10));
    // The dress job that stored the chair's mesh lists every format Meshy returned.
    await env.DB.prepare(
      "INSERT INTO generation_jobs (id, user_id, kind, mode, prompt, status, r2_key, output_keys) VALUES ('job-1', ?, 'object', '3D', 'a chair', 'succeeded', ?, ?)",
    )
      .bind(user.id, `${prefix}/models/job-1.glb`, JSON.stringify([`${prefix}/models/job-1.glb`, `${prefix}/models/job-1.fbx`, `${prefix}/models/job-1.usdz`]))
      .run();
    rich = {
      ...scene,
      settings: {
        ...scene.settings,
        "lens-film": { shots: [{ id: "s1", number: 1, cameraId: "cam", size: "WS", lens: 50, cameraHeight: 1.6, movement: "static", notes: "", thumbnail: null, dolly: null }] },
        "lens-games": { capsuleHeight: 1.8, capsuleRadius: 0.35, stepHeight: 0.45, jumpHeight: 1.2, jumpDistance: 3.5, minDoorWidth: 1, minDoorHeight: 2.1, eyeHeight: 1.65, runSpeed: 6, slopeLimit: 45, target: "PC", kitGrid: 4, kitSnap: false, lodSources: {chair: `${prefix}/models/job-1.glb`}, lods: { chair: [`${prefix}/models/job-1-lod1.glb`] } },
      },
      objects: [
        ...scene.objects,
        exact("cam", { kind: "camera", group: "cameras", name: "A camera", params: ff, position: { x: 0, y: 1.6, z: 6 } }),
        exact("lx1", { kind: "lighting_position", group: "lights", params: { type: "bar", label: "LX1", length: 10, height: 7 }, position: { x: 0, y: 7, z: -2 }, size: { width: 10, depth: 0.1, height: 0.1 } }),
        exact("f1", { kind: "fixture", group: "lights", name: "Profile 1", params: fixture }),
        { ...exact("w", { kind: "world", group: "set", params: defaultWorldParams({ state: "succeeded", splatKey: `${prefix}/worlds/w/job-w/splat.spz`, splatFormat: "spz" }) }), provenance: "visual only" as const },
      ],
    } as Scene;
    ctx = { env, userId: user.id, sceneId: scene.id, scene: rich };
  });
  const planned = async (kind: PackKind) => planPackage(rich, kind, await loadExtras(ctx, kind));
  const written = async (path: string, plan: Awaited<ReturnType<typeof planned>>, kind: PackKind) => {
    const f = plan.files.find((x) => x.path === path)!;
    return contributor(f.writer)!.write(path, rich, (await loadExtras(ctx, kind))[f.writer], ctx);
  };

  it("previs: USD layers on the shared writer, cameras, lights, PDFs and the world splat", async () => {
    const plan = await planned("previs");
    const files = Object.fromEntries(plan.files.map((f) => [f.path, f.fidelity]));
    expect(files).toMatchObject({
      "previs/scene.usda": "visual_only",
      "previs/cameras.usda": "visual_only",
      "previs/lights.usda": "exact",
      "previs/shot-list.pdf": "visual_only",
      "previs/plan.pdf": "visual_only",
      "previs/world/w.spz": "visual_only",
    });
    expect(plan.files.some((f) => /\.(gltf|glb)$/.test(f.path) && f.path.startsWith("previs/world"))).toBe(false);
    const root = (await written("previs/scene.usda", plan, "previs")) as string;
    expect(root).toContain("metersPerUnit = 0.01");
    expect(root).toMatch(/subLayers = \[\s+@\.\/cameras\.usda@,\s+@\.\/lights\.usda@,\s+@\.\/assets\.usda@,\s+@\.\/layout\.usda@/);
    const lights = (await written("previs/lights.usda", plan, "previs")) as string;
    expect(lights).toContain('def SphereLight "f1"');
    expect(lights).toContain('scenographistProvenance = "exact"');
    const cams = (await written("previs/cameras.usda", plan, "previs")) as string;
    expect(cams).toContain("float focalLength = 50");
    // Under the root's default prim, so a reference to the package keeps them.
    expect(cams).toMatch(/defaultPrim = "Scene"[\s\S]*def Xform "Scene"\s*\{\s*def Scope "Cameras"\s*\{\s*def Camera/);
    expect(cams).toContain('scenographistProvenance = "visual only"');
    const pdf = (await written("previs/plan.pdf", plan, "previs")) as Uint8Array;
    expect(new TextDecoder().decode(pdf.slice(0, 5))).toBe("%PDF-");
    expect(plan.files.find((f) => f.path === "previs/plan.pdf")!.estimatedBytes).toBe(pdf.byteLength);
    expect(((await written("previs/world/w.spz", plan, "previs")) as Uint8Array).byteLength).toBe(40);
  });

  it("stage: 1:50 drawings and an MVR with GDTF fixtures", async () => {
    const plan = await planned("stage");
    expect(plan.files.map((f) => f.path)).toEqual(expect.arrayContaining(["stage/ground-plan.pdf", "stage/section.pdf", "stage/rig.mvr"]));
    const mvr = readMvr((await written("stage/rig.mvr", plan, "stage")) as Uint8Array);
    expect(mvr.fixtures).toHaveLength(1);
  });

  it("engine: collision meshes, persisted LODs and the provider's FBX", async () => {
    const plan = await planned("engine");
    const paths = plan.files.map((f) => f.path);
    expect(paths).toEqual(expect.arrayContaining(["engine/collision.glb", "engine/lods/chair_lod1.glb", "models/chair.fbx", "models/chair.glb"]));
    expect(plan.files.find((f) => f.path === "engine/collision.glb")!.fidelity).toBe("visual_only");
    const glb = readGlbJson((await written("engine/collision.glb", plan, "engine")) as Uint8Array);
    expect(glb.nodes.map((n: { name: string }) => n.name)).toContain("riser-convcolonly");
    expect(glb.nodes.find((n: { name: string }) => n.name === "chair-convcolonly").extras.visualOnly).toBe(true);
    const manifest = JSON.parse((await written("engine/manifest.json", plan, "engine")) as string);
    expect(manifest.objects.find((o: { id: string }) => o.id === "chair")).toMatchObject({
      fbx: "models/chair.fbx",
      lods: ["engine/lods/chair_lod1.glb"],
      collision: { node: "chair-convcolonly", fidelity: "visual_only" },
    });
    expect(((await written("models/chair.fbx", plan, "engine")) as Uint8Array).byteLength).toBe(30);
    expect(plan.warnings).toContain("1 FBX copy is as the generation provider returned it, and links to textures are not checked: models/chair.fbx. If a texture is missing, use the GLB of the same object.");
  });

  it("bim: copies the provider's USDZ and drops the boxes-only warning for it", async () => {
    const plan = await planned("bim");
    expect(plan.files.find((f) => f.path === "models/chair.usdz")).toMatchObject({ fidelity: "visual_only", estimatedBytes: 20 });
    expect(plan.warnings.some((w) => w.includes("no generated mesh is written"))).toBe(false);
    expect(plan.warnings).toContain("1 USDZ copy is as the generation provider returned it, and links in binary USD layers are not checked: models/chair.usdz. Open it before you send the package.");
  });

  it("names the first five unchecked copies and counts the rest", () => {
    const files = Array.from({ length: 7 }, (_, i) => ({ writer: "models-fbx", path: `models/m${i}.fbx` }));
    expect(uncheckedCopies([...files, { writer: "models", path: "models/m0.glb" }])).toEqual([
      "7 FBX copies are as the generation provider returned them, and links to textures are not checked: models/m0.fbx, models/m1.fbx, models/m2.fbx, models/m3.fbx, models/m4.fbx and 2 more. If a texture is missing, use the GLB of the same object.",
    ]);
    expect(uncheckedCopies(files.slice(0, 5))[0]).toContain("models/m4.fbx. If a texture");
    expect(uncheckedCopies([{ writer: "models", path: "models/m0.glb" }])).toEqual([]);
  });

  it.each(['unbound','changed'])('engine: omits %s LODs from files and manifest with a visible warning',async(reason)=>{
    const settings=structuredClone(rich.settings['lens-games']) as {lodSources:Record<string,string>};
    if(reason==='unbound')delete settings.lodSources.chair;
    else settings.lodSources.chair=`users/${user.id}/models/previous.glb`;
    const changed={...rich,settings:{...rich.settings,'lens-games':settings}};
    const context={...ctx,scene:changed};
    const plan=planPackage(changed,'engine',await loadExtras(context,'engine'));
    expect(plan.files.some(f=>f.writer==='engine-lods')).toBe(false);
    expect(plan.warnings.join(' ')).toContain('source model is unverified or has changed');
    const writer=contributor('engine-manifest')!;
    const manifest=JSON.parse(await writer.write('engine/manifest.json',changed,{},context) as string);
    expect(manifest.objects.find((o:{id:string})=>o.id==='chair').lods).toEqual([]);
  });

  it("engine options: LOD0 only, no collision, a recorded texture limit; LOD0-2 keeps two LODs", async () => {
    const options = { lods: "lod0", collision: false, textureSize: 2048 };
    const changed = exportScene(rich, options);
    const context = { ...ctx, scene: changed, options };
    const plan = planPackage(changed, "engine", await loadExtras(context, "engine"), options);
    expect(plan.files.some((f) => f.writer === "engine-lods" || f.path === "engine/collision.glb")).toBe(false);
    expect(plan.files.some((f) => f.path === "models/chair.glb")).toBe(true);
    const writer = contributor("engine-manifest")!;
    const manifest = JSON.parse((await writer.write("engine/manifest.json", changed, await writer.load!(context), context)) as string);
    expect(manifest.collision).toBeNull();
    expect(manifest.textureMaxPx).toBe(2048);
    expect(manifest.objects.find((o: { id: string }) => o.id === "chair")).toMatchObject({ lods: [], collision: null, fidelity: "visual_only" });
    const keys = [1, 2, 3].map((n) => `users/${user.id}/models/job-1-lod${n}.glb`);
    for (const k of keys) await env.BUCKET.put(k, new Uint8Array(10));
    const three = { ...rich, settings: { ...rich.settings, "lens-games": { ...(rich.settings["lens-games"] as object), lods: { chair: keys } } } } as Scene;
    const two = exportScene(three, { lods: "lod0-2" });
    const twoPlan = planPackage(two, "engine", await loadExtras({ ...ctx, scene: two }, "engine"), { lods: "lod0-2" });
    expect(twoPlan.files.filter((f) => f.writer === "engine-lods").map((f) => f.path)).toEqual(["engine/lods/chair_lod1.glb", "engine/lods/chair_lod2.glb"]);
    expect(twoPlan.files.filter((f) => f.writer === "engine-lods").every((f) => f.fidelity === "visual_only")).toBe(true);
    const all = planPackage(three, "engine", await loadExtras({ ...ctx, scene: three }, "engine"));
    expect(all.files.filter((f) => f.writer === "engine-lods")).toHaveLength(3);
  });

  it("never copies another user's stored keys", async () => {
    const foreign = {
      ...rich,
      objects: rich.objects.map((o) =>
        o.kind === "world" ? { ...o, params: { ...(o.params as object), splatKey: `users/${other.id}/worlds/x.spz` } } : o,
      ),
    } as Scene;
    const c = { ...ctx, scene: foreign };
    const plan = planPackage(foreign, "previs", await loadExtras(c, "previs"));
    expect(plan.files.some((f) => f.path.startsWith("previs/world/"))).toBe(false);
  });
});

// ---- #160: Cancelled, Download ZIP and per-pack options ----

describe("cancelling a package", () => {
  it("writes nothing after cancelling mid-run and reads Cancelled; owner only", async () => {
    const id = await createPackage("stage");
    const fileMessages = sent.slice(0, -1).map((m) => m.body);
    expect(fileMessages.length).toBeGreaterThan(2);
    await handleQueueBatch(batch([fileMessages[0]]), env);
    expect((await requestAs(other, `/api/exports/${id}/cancel`, json("POST", {}))).status).toBe(404);
    expect((await request(`/api/exports/${id}/cancel`, json("POST", {}))).status).toBe(401);
    const res = await requestAs(user, `/api/exports/${id}/cancel`, json("POST", {}));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id, status: "cancelled" });
    const before = (await env.BUCKET.list({ prefix: `users/${user.id}/exports/${id}/` })).objects.length;
    expect(before).toBe(1);
    const rest = batch([...fileMessages.slice(1), sent.at(-1)!.body]);
    await handleQueueBatch(rest, env);
    expect(rest.messages.every((m) => m.acked)).toBe(true);
    expect((await env.BUCKET.list({ prefix: `users/${user.id}/exports/${id}/` })).objects.length).toBe(1);
    const s = (await (await status(id)).json()) as { status: string; error: string; files: { status: string; url: string | null }[] };
    expect(s.status).toBe("cancelled");
    expect(s.error).toMatch(/Cancelled/);
    expect(s.files.filter((f) => f.status === "succeeded")).toHaveLength(1);
    expect(s.files.filter((f) => f.status === "cancelled")).toHaveLength(s.files.length - 1);
    expect(s.files.filter((f) => f.url)).toHaveLength(1);
    expect(await env.DB.prepare("SELECT stage FROM scenes WHERE id = ?").bind(scene.id).first("stage")).not.toBe("handed_off");
    // Idempotent; and a finished package cannot be cancelled.
    expect((await requestAs(user, `/api/exports/${id}/cancel`, json("POST", {}))).status).toBe(200);
    const done = await createPackage("bim");
    await handleQueueBatch(batch(sent.filter((m) => (m.body as { packageId?: string }).packageId === done).map((m) => m.body)), env);
    expect((await requestAs(user, `/api/exports/${done}/cancel`, json("POST", {}))).status).toBe(409);
  });

  it("takes back a file whose write finished after the cancel", async () => {
    const id = await createPackage("stage");
    const dxf = contributor("dxf-stage")!;
    const write = dxf.write.bind(dxf);
    vi.spyOn(dxf, "write").mockImplementation(async (...args) => {
      const out = await write(...args);
      expect((await requestAs(user, `/api/exports/${id}/cancel`, json("POST", {}))).status).toBe(200);
      return out;
    });
    const files = await env.DB.prepare("SELECT id, path FROM export_files WHERE package_id = ?").bind(id).all<{ id: string; path: string }>();
    const layout = files.results.find((f) => f.path === "stage/layout.dxf")!;
    await handleQueueBatch(batch([{ kind: "export", packageId: id, fileId: layout.id }]), env);
    expect((await env.BUCKET.list({ prefix: `users/${user.id}/exports/${id}/` })).objects).toHaveLength(0);
    const s = (await (await status(id)).json()) as { status: string; files: { path: string; status: string }[] };
    expect(s.status).toBe("cancelled");
    expect(s.files.find((f) => f.path === "stage/layout.dxf")!.status).toBe("cancelled");
  });
});

/** Central directory records of a ZIP, read independently of the writer. */
function centralDirectory(zip: Uint8Array) {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const end = zip.byteLength - 22;
  expect(v.getUint32(end, true)).toBe(0x06054b50);
  const count = v.getUint16(end + 10, true);
  let at = v.getUint32(end + 16, true);
  const out: { name: string; crc: number; size: number; offset: number; method: number }[] = [];
  for (let i = 0; i < count; i++) {
    expect(v.getUint32(at, true)).toBe(0x02014b50);
    const n = v.getUint16(at + 28, true);
    out.push({
      method: v.getUint16(at + 10, true),
      crc: v.getUint32(at + 16, true),
      size: v.getUint32(at + 24, true),
      offset: v.getUint32(at + 42, true),
      name: new TextDecoder().decode(zip.slice(at + 46, at + 46 + n)),
    });
    at += 46 + n + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
  }
  return out;
}
/** Reference bitwise CRC-32, separate from worker/lib/zip.ts's table. */
function referenceCrc(bytes: Uint8Array) {
  let c = 0xffffffff;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

describe("Download ZIP", () => {
  it("holds exactly the package's files with identical bytes; another user gets 404", async () => {
    const id = await createPackage("engine", { target: "ue5" });
    expect((await requestAs(user, `/api/exports/${id}/archive`)).status).toBe(409);
    await handleQueueBatch(batch(sent.map((m) => m.body)), env);
    const s = (await (await status(id)).json()) as { status: string; files: { path: string; url: string }[] };
    expect(s.status).toBe("succeeded");
    expect((await requestAs(other, `/api/exports/${id}/archive`)).status).toBe(404);
    const res = await requestAs(user, `/api/exports/${id}/archive`);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/zip");
    expect(res.headers.get("Content-Disposition")).toContain(".zip");
    const zip = new Uint8Array(await res.arrayBuffer());
    expect(Number(res.headers.get("Content-Length"))).toBe(zip.byteLength);
    const unzipped = unzipSync(zip);
    expect(Object.keys(unzipped).sort()).toEqual(s.files.map((f) => f.path).sort());
    const records = centralDirectory(zip);
    for (const f of s.files) {
      const one = new Uint8Array(await (await requestAs(user, f.url)).arrayBuffer());
      expect(unzipped[f.path]).toEqual(one);
      const record = records.find((r) => r.name === f.path)!;
      expect(record).toMatchObject({ method: 0, size: one.byteLength, crc: referenceCrc(one) });
      // Stored bytes sit right after the local header.
      const local = new DataView(zip.buffer, zip.byteOffset + record.offset);
      expect(local.getUint32(0, true)).toBe(0x04034b50);
      const start = record.offset + 30 + local.getUint16(26, true) + local.getUint16(28, true);
      expect(zip.slice(start, start + one.byteLength)).toEqual(one);
    }
  });

  it("computes the standard CRC-32 and refuses a stream of the wrong length", async () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
    const bad = zipStream([{ name: "a.txt", size: 5, open: async () => new Uint8Array(3) }]);
    await expect(new Response(bad).arrayBuffer()).rejects.toThrow();
    const empty = new Uint8Array(await new Response(zipStream([])).arrayBuffer());
    expect(empty.byteLength).toBe(zipSize([]));
    expect(unzipSync(empty)).toEqual({});
  });
});

describe("ZIP entry names", () => {
  it("never lets an object id escape the folder the ZIP is unpacked into", async () => {
    const evil = "../../../../tmp/evil";
    const key = `users/${user.id}/models/job-evil.glb`;
    await env.BUCKET.put(key, providerGlb());
    const res = await writeScene(
      env,
      user.id,
      scene.id,
      { baseRevision: scene.revision, ops: [{ type: "add", object: object(evil, 8, { group: "props", asset: key }) }] },
      "test",
      "generated asset",
    );
    expect(res.status).toBe(200);
    scene = await current();
    const id = await createPackage("engine");
    await handleQueueBatch(batch(sent.map((m) => m.body)), env);
    const s = (await (await status(id)).json()) as { status: string; files: { path: string; url: string }[] };
    expect(s.status).toBe("succeeded");
    const stem = fileStem(evil);
    expect(stem).not.toContain("/");
    expect(s.files.map((f) => f.path)).toContain(`models/${stem}.glb`);
    // The renamed mesh is still the object's own bytes, and the manifest points at it.
    const mesh = s.files.find((f) => f.path === `models/${stem}.glb`)!;
    expect(new Uint8Array(await (await requestAs(user, mesh.url)).arrayBuffer())).toEqual(
      providerGlb(),
    );
    const archive = await requestAs(user, `/api/exports/${id}/archive`);
    expect(archive.status).toBe(200);
    const names = centralDirectory(new Uint8Array(await archive.arrayBuffer())).map((r) => r.name);
    for (const name of names) expect(name.split("/")).not.toContain("..");
    expect(names).toContain(`models/${stem}.glb`);
  });

  it("keeps ordinary ids unchanged and distinct unsafe ids apart", () => {
    expect(fileStem("chair")).toBe("chair");
    expect(fileStem("3f2a-9c.b_1")).toBe("3f2a-9c.b_1");
    expect(fileStem("a/b")).not.toBe(fileStem("a\\b"));
    expect(fileStem("a/b")).not.toBe("a_b");
    for (const id of ["..", "a\\b", "x%2Fy", "c:d", "q?#"]) expect(fileStem(id)).not.toMatch(/[\/\\%?#:]|^\.\.?$/);
  });

  it("refuses an unsafe entry name instead of writing a bad archive", () => {
    for (const name of ["../x", "a/../b", "/abs", "a\\b", "C:/x", "a//b", "./a", "a/", "nul\0"])
      expect(() => zipSize([{ name, size: 1 }]), name).toThrow(ZipEntryNameError);
    expect(zipSize([{ name: "models/chair.glb", size: 1 }])).toBeGreaterThan(0);
  });
});

describe("per-pack options", () => {
  type Plan = { files: { path: string; writer: string; fidelity: string }[]; warnings: string[] };
  const planned = async (kind: string, options: object) => {
    const res = await requestAs(user, `/api/scenes/${scene.id}/exports/plan`, json("POST", { kind, options }));
    expect(res.status).toBe(200);
    return (await res.json()) as Plan;
  };

  it("omitting blockout removes it from the plan and the manifest", async () => {
    const plan = await planned("engine", { blockout: "omit" });
    expect(plan.warnings.join(" ")).not.toContain("still blockout");
    expect(plan.warnings).toContain("1 object is left out by the package options");
    const id = await createPackage("engine", { blockout: "omit" });
    await handleQueueBatch(batch(sent.map((m) => m.body)), env);
    const manifest = (await (await requestAs(user, `/api/exports/${id}/files/engine/manifest.json`)).json()) as { objects: { id: string }[] };
    expect(manifest.objects.map((o) => o.id).sort()).toEqual(["chair", "wall"]);
    const gltf = readGlbJson(new Uint8Array(await (await requestAs(user, `/api/exports/${id}/files/engine/scene.glb`)).arrayBuffer()));
    expect(gltf.nodes.map((n: { extras: { id: string } }) => n.extras.id)).not.toContain("riser");
    const bim = await planned("bim", { blockout: "omit" });
    const csv = parseCsv(writeSchedule(exportScene(scene, { blockout: "omit" })));
    expect(csv.slice(1).map((r) => r[0])).not.toContain("Object riser");
    expect(bim.files.map((f) => f.path)).toContain("bim/schedule.csv");
  });

  it("proxies never mark a generated mesh exact; omitting visual-only objects drops them", async () => {
    const proxies = await planned("previs", { visualOnly: "proxies" });
    expect(proxies.files.find((f) => f.path === "models/chair.glb")!.fidelity).toBe("visual_only");
    // Even a generated object wrongly stored as exact copies a visual-only mesh.
    const wrong = { ...scene, objects: scene.objects.map((o) => (o.id === "chair" ? { ...o, provenance: "exact" as const } : o)) };
    const plan = planPackage(wrong, "engine", { models: { sizes: { chair: 12 } }, "engine-manifest": { target: "godot4" } }, { visualOnly: "proxies" });
    expect(plan.files.find((f) => f.path === "models/chair.glb")!.fidelity).toBe("visual_only");
    const omitted = await planned("previs", { visualOnly: "omit" });
    expect(omitted.files.some((f) => f.path.startsWith("models/"))).toBe(false);
    expect(omitted.files.some((f) => f.path === "previs/assets.usda")).toBe(false);
    // The two exact boxes remain, so the layout is exact.
    expect(omitted.files.find((f) => f.path === "previs/layout.usda")!.fidelity).toBe("exact");
  });

  it("a request without options writes the same bytes as before and as explicit defaults", async () => {
    expect(exportScene(scene, {})).toBe(scene);
    expect(exportScene(scene, { target: "ue5" })).toBe(scene);
    const read = async (id: string) => {
      const s = (await (await status(id)).json()) as { files: { path: string; url: string }[] };
      return Object.fromEntries(await Promise.all(s.files.map(async (f) => [f.path, new Uint8Array(await (await requestAs(user, f.url)).arrayBuffer())])));
    };
    for (const kind of ["engine", "stage"] as const) {
      sent = [];
      const plain = await createPackage(kind);
      const plainOptions = await env.DB.prepare("SELECT options FROM export_packages WHERE id = ?").bind(plain).first("options");
      expect(plainOptions).toBe(kind === "engine" ? "{}" : '{"openingWriterProfile":1,"packageInfoProfile":1}');
      const explicit = await createPackage(kind, { blockout: "boxes", visualOnly: "proxies", collision: true });
      await handleQueueBatch(batch(sent.map((m) => m.body)), env);
      const a = await read(plain), b = await read(explicit);
      expect(Object.keys(a).length).toBeGreaterThan(0);
      // The package details name the options that were asked for; every other file is the same.
      const { "package-info.json": plainInfo, ...plainFiles } = a, { "package-info.json": explicitInfo, ...explicitFiles } = b;
      expect(plainFiles).toEqual(explicitFiles);
      if (kind === "stage") {
        const [p, e] = [plainInfo, explicitInfo].map((x) => JSON.parse(new TextDecoder().decode(x)));
        expect(p.package.settings).toEqual({});
        expect({ ...e, package: p.package }).toEqual(p);
        expect(e.package.settings).toEqual({ blockout: "boxes", visualOnly: "proxies", collision: true });
      } else expect(plainInfo ?? explicitInfo).toBeUndefined();
      // And the same bytes the writers produce without any options at all.
      const ctx: ExportContext = { env, userId: user.id, sceneId: scene.id, scene };
      for (const path of ["engine/scene.glb", "stage/layout.dxf"].filter((p) => p in a)) {
        const f = (await (await status(plain)).json() as { files: { path: string; writer: string }[] }).files.find((x) => x.path === path)!;
        const w = contributor(f.writer)!;
        const out = await w.write(path, scene, w.load ? await w.load(ctx) : undefined, ctx);
        expect(a[path]).toEqual(typeof out === "string" ? new TextEncoder().encode(out) : out);
      }
    }
  });

  it("pins an explicit engine profile while preserving queued legacy writers and public request options", async () => {
    const profiled = await createPackage("engine", { target: "godot4", collision: false });
    const legacy = await createPackage("engine", { target: "godot4" });
    // An already-queued request from the previous release has no internal profile.
    await env.DB.prepare("UPDATE export_packages SET options = ? WHERE id = ?")
      .bind(JSON.stringify({ target: "godot4" }), legacy).run();
    const row = await env.DB.prepare("SELECT options FROM export_packages WHERE id = ?").bind(profiled).first<string>("options");
    expect(JSON.parse(row!)).toMatchObject({ engineWriterProfile: 3 });
    await handleQueueBatch(batch(sent.map((m) => m.body)), env);
    const manifest = async (id: string) => (await requestAs(user, `/api/exports/${id}/files/engine/manifest.json`)).json();
    expect(await manifest(profiled)).toMatchObject({ profile: { version: 3, collision: "absent" } });
    expect(await manifest(legacy)).not.toHaveProperty("profile");
    const body = await (await status(profiled)).json();
    expect(body).toMatchObject({ options: { target: "godot4", collision: false } });
    expect(body).not.toHaveProperty("options.engineWriterProfile");
  });

  it("refuses unknown option values", async () => {
    for (const options of [{ textureSize: 999 }, { lods: "lod5" }, { planScale: 33 }, { paper: "Letter" }, { blockout: "hide" }]) {
      const res = await requestAs(user, `/api/scenes/${scene.id}/exports/plan`, json("POST", { kind: "stage", options }));
      expect(res.status).toBe(400);
    }
  });

  it("plan scale and paper reach the drawings; a sheet the drawing outgrows is named", async () => {
    const pdf = await PDFDocument.load(await stagePlanPdf(scene, drawingOptions({ planScale: 200, paper: "A2" })));
    expect(pdf.getKeywords()).toContain("scale:1:200");
    // At 1:200 the plan fits A4; A2 is the smallest sheet asked for: 594 mm wide.
    expect(pdf.getPage(0).getWidth()).toBeCloseTo((594 * 72) / 25.4, 1);
    const shapes = stagePlanShapes(scene);
    expect(layout(shapes, 50).sheet.name).not.toBe("A0");
    expect(layout(shapes, 50, "A0").sheet.name).toBe("A0");
    const plan = await planned("stage", { planScale: 20, paper: "A4" });
    expect(plan.warnings.some((w) => /ground plan does not fit A4 at 1:20; it is drawn on A\d|custom/.test(w))).toBe(true);
    expect(plan.files.map((f) => f.path)).toEqual(expect.arrayContaining(["stage/ground-plan.pdf", "stage/section.pdf"]));
  });
});
