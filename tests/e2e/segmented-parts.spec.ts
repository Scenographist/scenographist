import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { glbJson, glbParts } from "../../shared/glb-parts";
import { splitOps } from "../../shared/parts-split";
import type { SceneObject } from "../../shared/scene";
test("renders actual repeated-node parts, preserves original materials, hides and reopens them", async ({
  page,
  context,
}, info) => {
  expect(
    (
      await context.request.post("/api/auth/register", {
        data: {
          email: `parts-mesh-${crypto.randomUUID()}@example.test`,
          password: "test-password-123",
        },
      })
    ).status(),
  ).toBe(201);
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
  await page.getByRole("button", { name: "Assembly", exact: true }).dblclick();
  await expect(
    page.getByRole("region", { name: "Parts of Assembly" }),
  ).toBeVisible();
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
