import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { fixtureOwner } from "./fixture-auth";
import { glbJson, glbParts } from "../../shared/glb-parts";
import { splitOps } from "../../shared/parts-split";
import type { SceneObject } from "../../shared/scene";
test("renders actual repeated-node parts, preserves original materials, hides and reopens them", async ({
  page,
  context,
}, info) => {
  await fixtureOwner(context,"small-mesh-ui");
  const project = await (
    await context.request.post("/api/projects", {
      data: {
        title: "Analytic part fixture",
        category: "stage-design",
        chatType: "concept",
      },
    })
  ).json();
  const scene = await (
    await context.request.post(`/api/projects/${project.id}/scenes`, {
      data: { title: "Nested assembly" },
    })
  ).json();
  await page.goto(`/studio/${scene.id}`);
  await page.getByRole("button", { name: "Dress 2", exact: true }).click();
  const stats = page.getByLabel("Scene viewport").getByText(/fps/).last();
  await expect(stats).toContainText("tris");
  const triangles = async () =>
    Number(
      (await stats.textContent())
        ?.match(/([\d,]+) tris/)?.[1]
        .replaceAll(",", "") ?? 0,
    );
  const baseline = await triangles();
  const bytes = await readFile("tests/fixtures/parts/case-0.glb");
  const upload = await context.request.post("/api/assets", {
    data: bytes,
    headers: { "Content-Type": "model/gltf-binary" },
  });
  expect(upload.status()).toBe(201);
  const { key } = await upload.json();
  const object: SceneObject = {
    id: "assembly",
    parentId: null,
    name: "Assembly",
    group: "props",
    role: "assembly",
    kind: "box",
    params: {},
    position: { x: 0, y: 2, z: 0 },
    size: { width: 5, height: 4, depth: 5 },
    rotation: { x: 0, y: 0, z: 0 },
    status: "draft",
    asset: key,
    material: null,
    notes: null,
    visible: true,
    locked: false,
    provenance: "visual only",
  };
  const ops = splitOps(
    [],
    object,
    glbParts(glbJson(bytes)),
    key,
    (i) => `part-${i}`,
  );
  const { provenance, ...input } = object;
  const edited = await context.request.post(`/api/scenes/${scene.id}/ops`, {
    data: {
      baseRevision: scene.revision,
      ops: [{ type: "add", object: input }, ...ops],
    },
  });
  expect(edited.ok(), await edited.text()).toBe(true);
  // Four tetrahedron primitives have16 triangles; bounding-box placeholders
  // would add36 triangles and the whole parent would double-render its parts.
  await expect.poll(triangles).toBe(baseline + 16);
  // Recorded job progress only: no provider job is created or charged. Keep
  // the real estimate endpoint so the unapproved product-price gate stays on.
  let polls = 0;
  await page.route(`**/api/scenes/${scene.id}/objects/assembly/split/jobs`, async (route) => {
    polls++;
    await route.fulfill({
      status: polls === 2 ? 503 : 200,
      contentType: "application/json",
      body: JSON.stringify(polls === 2 ? { error: "Interrupted split progress fixture" }
        : { jobs: [{ id: "recorded-split", status: "running", progress: polls === 1 ? 10 : 80, error: null }] }),
    });
  });
  await page.getByRole("button", { name: "Assembly", exact: true }).dblclick();
  await expect(
    page.getByRole("region", { name: "Parts of Assembly" }),
  ).toBeVisible();
  const split = page.getByRole("region", { name: "Split into parts", exact: true });
  await expect(split.getByTestId("split-running")).toContainText("10%");
  await expect(split.getByRole("alert")).toHaveText("Interrupted split progress fixture");
  await info.attach("recorded-split-progress-interrupted", { body: await page.screenshot(), contentType: "image/png" });
  await expect(split.getByTestId("split-running")).toContainText("80%");
  await expect(split.getByRole("alert")).toHaveCount(0);
  await expect(split.getByText("Estimate unavailable · no price configured")).toBeVisible();
  await info.attach("recorded-split-progress-recovered", { body: await page.screenshot(), contentType: "image/png" });
  await page
    .getByRole("button", { name: "Panel", exact: true })
    .first()
    .click();
  const inspector = page.getByRole("region", { name: "Part", exact: true });
  await expect(
    inspector.getByText("visual only", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: /^measure M$/i }).click();
  await expect.poll(triangles).toBe(baseline + 16);
  const before = await triangles();
  await inspector
    .getByRole("button", { name: "Hide part", exact: true })
    .click();
  await expect.poll(triangles).toBe(before - 4);
  await page.reload();
  await page.getByRole("button", { name: "Assembly", exact: true }).dblclick();
  await page
    .getByRole("button", { name: "Panel", exact: true })
    .first()
    .click();
  await expect(
    inspector.getByRole("button", { name: "Show part", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: /^measure M$/i }).click();
  await inspector
    .getByRole("button", { name: "Show part", exact: true })
    .click();
  await expect.poll(triangles).toBe(before);
  await page.getByLabel("Exploded view", { exact: true }).fill("0.5");
  await expect(page.getByText(/Box retained/)).toHaveCount(0);
  await page.getByLabel("Scene viewport").locator("canvas").hover();
  await page.mouse.wheel(0, -900);
  await info.attach("actual-segmented-meshes", {
    body: await page.screenshot(),
    contentType: "image/png",
  });
});

test("keeps large-offset and affine-matrix assemblies editable after real GLB import", async ({ page, context }, info) => {
  await fixtureOwner(context, "part-transform-fixtures");
  const project = await (await context.request.post("/api/projects", {
    data: { title: "Transform fixtures", category: "stage-design", chatType: "concept" },
  })).json();
  // Independent metre-space expectations, authored from the transforms and
  // unit tetrahedra; they are not measured from the generated scene output.
  for (const fixture of [
    { index: 4, size: { width: 6, height: 4, depth: 2 }, y: 2, positions: [{ x: -2, y: 1, z: 0 }, { x: 2, y: 3, z: 0 }] },
    { index: 5, size: { width: 3, height: 6, depth: 0.5 }, y: 3, positions: [{ x: 1, y: 1, z: 0 }, { x: -1, y: 5, z: 0 }] },
  ]) {
    const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: `Assembly ${fixture.index}` } })).json();
    await page.goto(`/studio/${scene.id}`);
    await page.getByRole("button", { name: "Dress 2", exact: true }).click();
    const stats = page.getByLabel("Scene viewport").getByText(/fps/).last();
    await expect(stats).toContainText("tris");
    const triangles = async () => Number((await stats.textContent())?.match(/([\d,]+) tris/)?.[1].replaceAll(",", "") ?? 0);
    const baseline = await triangles();
    const bytes = await readFile(`tests/fixtures/parts/case-${fixture.index}.glb`);
    const upload = await context.request.post("/api/assets", { data: bytes, headers: { "Content-Type": "model/gltf-binary" } });
    expect(upload.status()).toBe(201);
    const { key } = await upload.json();
    const object: SceneObject = {
      id: "source", parentId: null, name: "Assembly", group: "props", role: "assembly", kind: "box", params: {},
      position: { x: 0, y: fixture.y, z: 0 }, size: fixture.size, rotation: { x: 0, y: 0, z: 0 },
      status: "draft", asset: key, material: null, notes: null, visible: true, locked: false, provenance: "visual only",
    };
    const ops = splitOps([], object, glbParts(glbJson(bytes)), key, i => `piece-${i}`);
    const { provenance, ...input } = object;
    const response = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [{ type: "add", object: input }, ...ops] } });
    expect(response.ok(), await response.text()).toBe(true);
    const saved = await response.json();
    const parts = saved.objects.filter((o: SceneObject) => o.kind === "part") as SceneObject[];
    expect(parts.map(p => p.position)).toEqual(fixture.positions);
    expect(parts.every(p => p.provenance === "visual only")).toBe(true);
    await expect.poll(triangles).toBe(baseline + 12);
    await page.getByRole("button", { name: "Assembly", exact: true }).dblclick();
    await page.getByRole("region", { name: "Parts of Assembly" }).getByRole("button", { name: "Panel", exact: true }).first().click();
    const inspector = page.getByRole("region", { name: "Part", exact: true });
    // Measure mode excludes transform-gizmo triangles from the mesh count.
    await page.getByRole("button", { name: /^measure M$/i }).click();
    await inspector.getByRole("button", { name: "Hide part", exact: true }).click();
    await expect.poll(triangles).toBe(baseline + 8);
    await page.reload();
    await page.getByRole("button", { name: "Dress 2", exact: true }).click();
    await page.getByRole("button", { name: "Assembly", exact: true }).dblclick();
    await page.getByRole("region", { name: "Parts of Assembly" }).getByRole("button", { name: "Panel", exact: true }).first().click();
    await page.getByRole("button", { name: /^measure M$/i }).click();
    await inspector.getByRole("button", { name: "Show part", exact: true }).click();
    await expect.poll(triangles).toBe(baseline + 12);
    await page.getByLabel("Exploded view", { exact: true }).fill("0.5");
    await info.attach(`editable-transform-${fixture.index}`, { body: await page.screenshot(), contentType: "image/png" });
  }
});
