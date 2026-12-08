import { expect, test } from "@playwright/test";
import * as THREE from "three";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Scene, SceneObjectInput } from "../../shared/scene";
import { fixtureOwner } from "./fixture-auth";
import { rendererInfo } from "./renderer-info";
import { lodRigGlb } from "./lod-fixture";
const hash = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const json = (data: Buffer) =>
  JSON.parse(data.subarray(20, 20 + data.readUInt32LE(12)).toString());

/** Independent GLB JSON/binary oracle, not the production measurement helper. */
function measuredTriangles(doc: any) {
  let count = 0;
  const visit = (index: number) => {
    const node = doc.nodes[index],
      extension = node.extensions?.EXT_mesh_gpu_instancing;
    const instances = extension
      ? doc.accessors[Object.values(extension.attributes)[0] as number].count
      : 1;
    if (node.mesh !== undefined)
      for (const p of doc.meshes[node.mesh].primitives)
        count +=
          ((p.indices === undefined
            ? doc.accessors[p.attributes.POSITION].count
            : doc.accessors[p.indices].count) /
            3) *
          instances;
    for (const child of node.children ?? []) visit(child);
  };
  for (const root of doc.scenes[doc.scene ?? 0].nodes) visit(root);
  return count;
}
function worldMatrices(doc: any) {
  const matrices = new Map<string, THREE.Matrix4>();
  const visit = (index: number, parent: THREE.Matrix4) => {
    const node = doc.nodes[index],
      local = node.matrix
        ? new THREE.Matrix4().fromArray(node.matrix)
        : new THREE.Matrix4().compose(
            new THREE.Vector3().fromArray(node.translation ?? [0, 0, 0]),
            new THREE.Quaternion().fromArray(node.rotation ?? [0, 0, 0, 1]),
            new THREE.Vector3().fromArray(node.scale ?? [1, 1, 1]),
          );
    const world = parent.clone().multiply(local);
    if (node.name) matrices.set(node.name.replaceAll(" ", "_"), world);
    for (const child of node.children ?? []) visit(child, world);
  };
  for (const root of doc.scenes[doc.scene ?? 0].nodes)
    visit(root, new THREE.Matrix4());
  return matrices;
}
function tuples(bytes: Buffer, doc: any, primitive: any) {
  const bin = 28 + bytes.readUInt32LE(12),
    attributes = ["POSITION", "NORMAL", "TEXCOORD_0"].map(
      (name) => doc.accessors[primitive.attributes[name]],
    );
  return Array.from({ length: attributes[0].count }, (_, i) =>
    attributes
      .flatMap((a: any) => {
        const view = doc.bufferViews[a.bufferView],
          size = a.type === "VEC2" ? 2 : 3;
        expect(a.componentType).toBe(5126);
        return Array.from({ length: size }, (_, j) =>
          bytes
            .readFloatLE(
              bin +
                (view.byteOffset ?? 0) +
                (a.byteOffset ?? 0) +
                i * (view.byteStride ?? size * 4) +
                j * 4,
            )
            .toFixed(5),
        );
      })
      .join(","),
  );
}

test("measures instances, deterministically optimizes and verifies actual LODs, previews, cancels and rejects stale sources", async ({
  page,
  context,
}, info) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1920, height: 1200 });
  await fixtureOwner(context, "workspace-ui");
  const api = context.request;
  const project = await (
    await api.post("/api/projects", {
      data: {
        title: "Measured LODs",
        category: "set-design",
        chatType: "concept",
      },
    })
  ).json();
  let scene: Scene = await (
    await api.post(`/api/projects/${project.id}/scenes`, {
      data: {
        title: "Instanced LOD rig",
        discipline: "game",
        bounds: { width: 24, depth: 18, height: 12 },
      },
    })
  ).json();
  const fixture = lodRigGlb();
  const upload = async (data: Buffer) => {
    const response = await api.post("/api/assets", {
      data,
      headers: { "Content-Type": "model/gltf-binary" },
    });
    expect(response.status()).toBe(201);
    return (await response.json()).key as string;
  };
  const source = await upload(fixture.bytes);
  const originalDoc = json(fixture.bytes),
    originalTuples = new Set(
      tuples(fixture.bytes, originalDoc, originalDoc.meshes[0].primitives[0]),
    );
  expect(measuredTriangles(originalDoc)).toBe(fixture.triangles);
  const object: SceneObjectInput = {
    id: "rig",
    name: "Instanced rig",
    kind: "box",
    group: "set",
    role: "prop",
    params: {},
    parentId: null,
    position: { x: -3.25, y: 4, z: 0 },
    rotation: { x: 15, y: 25, z: -10 },
    size: { width: 6, depth: 3, height: 4 },
    status: "draft",
    asset: source,
    material: null,
    notes: "Owner",
    visible: true,
    locked: false,
  };
  const added = await api.post(`/api/scenes/${scene.id}/ops`, {
    data: { baseRevision: scene.revision, ops: [{ type: "add", object }] },
  });
  expect(added.status(), await added.text()).toBe(200);
  scene = await added.json();
  const read = async (): Promise<Scene> =>
    (await api.get(`/api/scenes/${scene.id}`)).json();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    const probe = ((window as any).lodProbe = {
      workers: 0,
      started: 0,
      buffers: 0,
    });
    const Original = Worker;
    const buffers = new WeakSet<WebGLBuffer>(),
      create = WebGL2RenderingContext.prototype.createBuffer,
      destroy = WebGL2RenderingContext.prototype.deleteBuffer;
    WebGL2RenderingContext.prototype.createBuffer = function () {
      const b = create.call(this);
      if (b) {
        buffers.add(b);
        probe.buffers++;
      }
      return b;
    };
    WebGL2RenderingContext.prototype.deleteBuffer = function (b) {
      if (b && buffers.delete(b)) probe.buffers--;
      destroy.call(this, b);
    };
    window.Worker = class extends Original {
      stopped = false;
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        probe.workers++;
        probe.started++;
      }
      terminate() {
        if (!this.stopped) {
          this.stopped = true;
          probe.workers--;
        }
        super.terminate();
      }
    };
  });
  await page.goto(`/studio/${scene.id}`);
  await page.getByRole("button", { name: "Blockout 1", exact: true }).click();
  await page.getByLabel("Instanced rig", { exact: true }).click();
  const collapse = page.getByRole("button", {
    name: "Collapse dock",
    exact: true,
  });
  if (await collapse.count()) await collapse.click();
  const budgets = page.getByTestId("object-budgets");
  await expect(budgets).toContainText(
    `${fixture.triangles.toLocaleString()} /`,
  );
  const make = () =>
    budgets.getByRole("button", { name: "Make LODs", exact: true }).click();
  const reports: string[] = [];
  async function generate() {
    const before = (await read()).revision;
    await make();
    await expect(page.getByTestId("lod-report")).toBeVisible({
      timeout: 60_000,
    });
    await expect.poll(async () => (await read()).revision).toBe(before + 1);
    const after = await read(),
      settings = after.settings["lens-games"] as {
        lods: Record<string, string[]>;
        lodSources: Record<string, string>;
      };
    expect(after.objects).toEqual(scene.objects);
    expect(settings.lodSources.rig).toBe(source);
    const files: Buffer[] = [];
    for (const key of settings.lods.rig) {
      const response = await api.get(`/api/assets/${key}`);
      expect(response.ok()).toBe(true);
      files.push(await response.body());
    }
    reports.push((await page.getByTestId("lod-report").textContent())!);
    for (const file of files) {
      const doc = json(file);
      const outputMatrices = worldMatrices(doc);
      for (const [name, matrix] of worldMatrices(originalDoc)) {
        expect(outputMatrices.has(name)).toBe(true);
        for (let i = 0; i < 16; i++)
          expect(outputMatrices.get(name)!.elements[i]).toBeCloseTo(
            matrix.elements[i],
            5,
          );
      }
      expect(measuredTriangles(doc)).toBeLessThan(fixture.triangles);
      expect(doc.extensionsUsed).toContain("EXT_mesh_gpu_instancing");
      expect(
        Array.from(new Set(doc.materials.map((m: any) => m.name))),
      ).toEqual(["Owner red", "Owner blue"]);
      for (const material of doc.materials)
        expect(material.pbrMetallicRoughness).toMatchObject(
          json(fixture.bytes).materials.find(
            (m: any) => m.name === material.name,
          ).pbrMetallicRoughness,
        );
      for (const m of doc.meshes)
        for (const p of m.primitives) {
          expect(p.attributes).toHaveProperty("NORMAL");
          expect(p.attributes).toHaveProperty("TEXCOORD_0");
          for (const tuple of tuples(file, doc, p))
            expect(originalTuples.has(tuple)).toBe(true);
        }
      expect(doc.asset.copyright).toBe(
        "Scenographist original test fixture, MIT",
      );
    }
    await expect
      .poll(() => page.evaluate(() => (window as any).lodProbe.workers))
      .toBe(0);
    return { files, settings };
  }
  const first = await generate();
  expect(reports[0]).toContain(
    `Source: ${fixture.triangles.toLocaleString()} triangles`,
  );
  // Preview actual uploaded geometry beside the source; switching levels must
  // not leave old preview geometry or decoder workers attached.
  const slider = page.getByLabel("LOD level");
  const buffers = () =>
    page.evaluate(() => (window as any).lodProbe.buffers as number);
  const renderTriangles = async () =>
    Number(
      (
        (await page
          .getByLabel("Scene viewport")
          .last()
          .getByText(/fps/)
          .first()
          .textContent()) ?? ""
      )
        .match(/([\d,]+) tris/)?.[1]
        .replaceAll(",", "") ?? 0,
    );
  await expect.poll(renderTriangles).toBeGreaterThan(fixture.triangles);
  const renderedSource = await renderTriangles();
  const baseline = await buffers();
  expect(baseline).toBeGreaterThan(0);
  for (const level of [1, 2, 3, 1, 0]) {
    await slider.focus();
    await slider.press("Home");
    for (let i = 0; i < level; i++) await slider.press("ArrowRight");
    if (level)
      await expect(page.getByTestId("lod-count")).toContainText(
        "triangles · target",
      );
    if (level) {
      await expect.poll(buffers).toBeGreaterThan(baseline);
      await expect.poll(renderTriangles).toBeGreaterThan(renderedSource);
    } else await expect.poll(buffers).toBe(baseline);
    if (level === 3)
      await info.attach("lod-render", {
        body: await page.screenshot(),
        contentType: "image/png",
      });
  }
  const second = await generate();
  expect(second.files.map(hash)).toEqual(first.files.map(hash));
  // Block a real source fetch, cancel, then allow its late response. No scene
  // edit may appear from that cancelled generation.
  let requested = false;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(`**/api/assets/${source}`, async (route) => {
    requested = true;
    await held;
    await route.continue().catch(() => {});
  });
  const beforeCancel = await read();
  await make();
  await expect.poll(() => requested).toBe(true);
  await page.getByRole("button", { name: "Cancel LODs", exact: true }).click();
  release();
  await expect(
    budgets.getByRole("button", { name: "Make LODs", exact: true }),
  ).toBeEnabled();
  expect((await read()).revision).toBe(beforeCancel.revision);
  await page.unroute(`**/api/assets/${source}`);
  const pack = await api.post(`/api/scenes/${scene.id}/exports`, {
    data: { kind: "engine" },
  });
  expect(pack.status()).toBe(202);
  const { id } = await pack.json();
  await expect
    .poll(
      async () => (await (await api.get(`/api/exports/${id}`)).json()).status,
      { timeout: 30_000 },
    )
    .toBe("succeeded");
  const result = await (await api.get(`/api/exports/${id}`)).json();
  for (let level = 1; level <= 3; level++) {
    const exported = result.files.find(
      (f: any) => f.path === `engine/lods/rig_lod${level}.glb`,
    );
    expect(exported).toBeTruthy();
    expect(hash(await (await api.get(exported.url)).body())).toBe(
      hash(second.files[level - 1]),
    );
  }
  // Replacing the source invalidates the binding even if historical LOD keys
  // remain. The engine planner must omit them and explain the decision.
  const draco = await upload(
    await readFile(new URL("../fixtures/gltf/draco.glb", import.meta.url)),
  );
  let live = await read();
  expect(
    (
      await api.post(`/api/scenes/${scene.id}/ops`, {
        data: {
          baseRevision: live.revision,
          ops: [{ type: "set asset", id: "rig", asset: draco }],
        },
      })
    ).ok(),
  ).toBe(true);
  await expect(
    page.getByText(/Saved LOD source is unverified or changed/),
  ).toBeVisible();
  const plan = await (
    await api.post(`/api/scenes/${scene.id}/exports/plan`, {
      data: { kind: "engine" },
    })
  ).json();
  expect(plan.files.some((f: any) => f.path.startsWith("engine/lods/"))).toBe(
    false,
  );
  expect(plan.warnings.join(" ")).toContain(
    "source model is unverified or has changed",
  );
  // Actual Draco decoding and optimization now uses the same configured
  // pipeline, rather than the old plain GLTFLoader.
  await expect(budgets).toContainText("12 /");
  await make();
  await expect(page.getByTestId("lod-report")).toContainText(
    "Source: 12 triangles",
    { timeout: 60_000 },
  );
  await expect
    .poll(() => page.evaluate(() => (window as any).lodProbe.workers))
    .toBe(2); // plan + perspective Draco source caches
  const empty: Scene = await (
    await api.post(`/api/projects/${project.id}/scenes`, {
      data: {
        title: "LOD empty scene",
        discipline: "game",
        bounds: scene.bounds,
      },
    })
  ).json();
  await page.evaluate(
    (id) => history.pushState(null, "", `/studio/${id}`),
    empty.id,
  );
  await expect(
    page.getByRole("heading", { name: empty.title, exact: true }),
  ).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => (window as any).lodProbe.workers))
    .toBe(0);
  expect(errors).toEqual([]);
  console.info(
    "LOD measured evidence",
    JSON.stringify({
      renderer: await rendererInfo(page),
      sourceTriangles: fixture.triangles,
      lodHashes: first.files.map(hash),
      bufferBaseline: baseline,
      report: reports[0],
    }),
  );
  await info.attach("lod-measurements", {
    body: JSON.stringify(
      {
        renderer: await rendererInfo(page),
        sourceHash: hash(fixture.bytes),
        sourceTriangles: fixture.triangles,
        lodHashes: first.files.map(hash),
        reports,
      },
      null,
      2,
    ),
    contentType: "application/json",
  });
});

test("optimizes a licensed static Meshopt fixture and refuses animation and KTX2 texture export without scene edits", async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  const api = context.request;
  await fixtureOwner(context, "lod-compression");
  const project = await (
    await api.post("/api/projects", {
      data: {
        title: "LOD compression",
        category: "set-design",
        chatType: "concept",
      },
    })
  ).json();
  let scene: Scene = await (
    await api.post(`/api/projects/${project.id}/scenes`, {
      data: {
        title: "LOD compression",
        discipline: "game",
        bounds: { width: 24, depth: 18, height: 12 },
      },
    })
  ).json();
  const upload = async (bytes: Buffer) => {
    const response = await api.post("/api/assets", {
      data: bytes,
      headers: { "Content-Type": "model/gltf-binary" },
    });
    expect(response.status()).toBe(201);
    return (await response.json()).key as string;
  };
  const animated = await readFile(
      new URL("../fixtures/gltf/meshopt.glb", import.meta.url),
    ),
    doc = json(animated);
  // A derived STATIC variant of the existing licensed Khronos fixture. Keep
  // all geometry, textures, copyright and binary bytes; remove only animation.
  delete doc.animations;
  const raw = Buffer.from(JSON.stringify(doc)),
    text = Buffer.concat([raw, Buffer.alloc((4 - (raw.length % 4)) % 4, 32)]),
    tail = animated.subarray(20 + animated.readUInt32LE(12)),
    header = Buffer.from(animated.subarray(0, 20));
  header.writeUInt32LE(20 + text.length + tail.length, 8);
  header.writeUInt32LE(text.length, 12);
  const asset = await upload(Buffer.concat([header, text, tail]));
  const object: SceneObjectInput = {
    id: "mesh",
    name: "Compressed source",
    kind: "box",
    group: "set",
    role: "prop",
    params: {},
    parentId: null,
    position: { x: 0, y: 2, z: 0 },
    rotation: { x: 0, y: 0, z: 0 },
    size: { width: 4, depth: 4, height: 4 },
    status: "draft",
    asset,
    material: null,
    notes: null,
    visible: true,
    locked: false,
  };
  scene = await (
    await api.post(`/api/scenes/${scene.id}/ops`, {
      data: { baseRevision: scene.revision, ops: [{ type: "add", object }] },
    })
  ).json();
  await page.goto(`/studio/${scene.id}`);
  await page.getByRole("button", { name: "Blockout 1", exact: true }).click();
  await page.getByLabel("Compressed source", { exact: true }).click();
  const make = () =>
    page
      .getByTestId("object-budgets")
      .getByRole("button", { name: "Make LODs", exact: true })
      .click();
  await make();
  await expect(page.getByTestId("lod-report")).toBeVisible({ timeout: 60_000 });
  const read = async (): Promise<Scene> =>
    (await api.get(`/api/scenes/${scene.id}`)).json();
  let live = await read();
  expect(live.revision).toBe(scene.revision + 1);
  for (const [bytes, message] of [
    [animated, /Animated and skinned/],
    [
      await readFile(new URL("../fixtures/gltf/basis.glb", import.meta.url)),
      /cannot preserve their texture export/,
    ],
  ] as const) {
    const key = await upload(bytes);
    live = await read();
    expect(
      (
        await api.post(`/api/scenes/${scene.id}/ops`, {
          data: {
            baseRevision: live.revision,
            ops: [{ type: "set asset", id: "mesh", asset: key }],
          },
        })
      ).ok(),
    ).toBe(true);
    await expect(
      page.getByText(/Saved LOD source is unverified or changed/),
    ).toBeVisible();
    await expect.poll(async () => (await read()).objects[0].asset).toBe(key);
    // Wait for the interface to observe the new revision before capturing it.
    await expect(
      page.getByText(new RegExp(`revision ${live.revision + 1}$`)),
    ).toBeVisible();
    const revision = (await read()).revision;
    await make();
    await expect(
      page.getByTestId("lod-progress").getByRole("alert"),
    ).toContainText(message);
    expect((await read()).revision).toBe(revision);
  }
});
