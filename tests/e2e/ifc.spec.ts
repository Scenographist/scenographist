import { expect, test } from "@playwright/test";
import type { Scene, SceneObjectInput } from "../../shared/scene";
import { fixtureOwner } from "./fixture-auth";
import { cubeGlb } from "./fixture-glb";

test("exports parametric IFC, proxy warnings, material bindings and schedule identity maps through Studio and the real queue", async ({
  page,
  context,
}, info) => {
  const api = context.request;
  await fixtureOwner(context, "ifc");
  const project = await (
    await api.post("/api/projects", {
      data: {
        title: "IFC layout",
        category: "architecture-concept",
        chatType: "concept",
      },
    })
  ).json();
  let scene: Scene = await (
    await api.post(`/api/projects/${project.id}/scenes`, {
      data: {
        title: "IFC parametric handoff",
        discipline: "architecture",
        bounds: { width: 24, depth: 18, height: 12 },
      },
    })
  ).json();
  const uploaded = await api.post("/api/assets", {
    data: cubeGlb(),
    headers: { "Content-Type": "model/gltf-binary" },
  });
  expect(uploaded.status()).toBe(201);
  const { key } = await uploaded.json();
  const name = "Owner finish 🌳 / " + "A".repeat(300);
  const object = (
    id: string,
    extra: Partial<SceneObjectInput>,
  ): SceneObjectInput => ({
    id,
    name: id,
    parentId: null,
    kind: "box",
    group: "set",
    role: "",
    params: {},
    position: { x: 0, y: 1, z: 0 },
    size: { width: 1, depth: 1, height: 1 },
    rotation: { x: 0, y: 0, z: 0 },
    asset: null,
    material: "owner",
    notes: null,
    status: "draft",
    visible: true,
    locked: false,
    ...extra,
  });
  const objects = [
    object("Assembly", {
      kind: "volume",
      material: null,
      position: { x: 0, y: 0.5, z: 0 },
      size: { width: 14, depth: 10, height: 1 },
    }),
    object("Ramp", {
      parentId: "Assembly",
      kind: "ramp",
      position: { x: -4, y: 2, z: 0 },
      size: { width: 2, depth: 3, height: 1 },
      rotation: { x: 12, y: 23, z: -8 },
    }),
    object("Stair", {
      parentId: "Assembly",
      kind: "stair",
      params: { riser: 0.2, going: 0.3 },
      position: { x: 4, y: 2, z: 0 },
      size: { width: 1.8, depth: 2.5, height: 1.4 },
    }),
    object("Owner chair", { group: "props", asset: key }),
  ];
  const added = await api.post(`/api/scenes/${scene.id}/ops`, {
    data: {
      baseRevision: scene.revision,
      ops: [
        {
          type: "set scene setting",
          key: "parts-materials",
          value: {
            locked: false,
            materials: [
              {
                id: "owner",
                name,
                color: "#abcdef",
                roughness: 0.6,
                metalness: 0,
              },
            ],
          },
        },
        ...objects.map((object) => ({ type: "add", object })),
      ],
    },
  });
  expect(added.status(), await added.text()).toBe(200);
  scene = await added.json();
  const before = structuredClone(scene);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`/studio/${scene.id}`);
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByTestId("pack-bim").click();
  await expect(dialog).toContainText("bim/schedule-map.json");
  await expect(dialog).toContainText("No complete BIM classification");
  await expect(dialog).toContainText("unsupported volume geometry");
  await expect(dialog).toContainText(
    "visual-only/generated geometry is not dimensionally verified",
  );
  const plan = await (
    await api.post(`/api/scenes/${scene.id}/exports/plan`, {
      data: { kind: "bim" },
    })
  ).json();
  expect(plan.files.find((f: any) => f.path === "bim/scene.ifc").fidelity).toBe(
    "visual_only",
  );
  const create = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/api/scenes/${scene.id}/exports`) &&
      response.request().method() === "POST",
  );
  await dialog.getByRole("button", { name: "Export", exact: true }).click();
  const response = await create;
  expect(response.status()).toBe(202);
  const pack = await response.json();
  await expect
    .poll(
      async () =>
        (await (await api.get(`/api/exports/${pack.id}`)).json()).status,
      { timeout: 30_000 },
    )
    .toBe("succeeded");
  const result = await (await api.get(`/api/exports/${pack.id}`)).json();
  const download = async (path: string) => {
    const f = result.files.find((f: any) => f.path === path);
    expect(f).toBeTruthy();
    const r = await api.get(f.url);
    expect(r.ok()).toBe(true);
    return r;
  };
  const ifc = await (await download("bim/scene.ifc")).text(),
    mapping = await (await download("bim/schedule-map.json")).json(),
    csv = await (await download("bim/schedule.csv")).text();
  expect(ifc.match(/IFCARBITRARYCLOSEDPROFILEDEF/g)).toHaveLength(2);
  expect(ifc).toContain("IFCRELASSOCIATESMATERIAL(");
  expect(ifc).toContain("IFCGROUP(");
  expect(ifc).toContain("bounding-box proxy");
  expect(ifc).not.toContain("ViewDefinition [ReferenceView]");
  expect(csv).toContain("Width (m)");
  expect(csv).toContain(name);
  const chair = mapping.rows.find((row: any) => row.item === "Owner chair");
  expect(chair.objectIds).toEqual(["Owner chair"]);
  expect(chair.materialName).toBe(name);
  expect(ifc).toContain(chair.ifcGlobalIds[0]);
  expect(await (await api.get(`/api/scenes/${scene.id}`)).json()).toEqual(
    before,
  );
  expect(errors).toEqual([]);
  await info.attach("ifc-queue-evidence", {
    body: JSON.stringify(
      {
        revision: scene.revision,
        warnings: plan.warnings,
        files: result.files.map((f: any) => f.path),
        schedule: mapping,
      },
      null,
      2,
    ),
    contentType: "application/json",
  });
});
