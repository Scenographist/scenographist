/** Shared scene fixtures for the Blockout, Dress, Takes, Command and World suites. */
import { expect } from "vitest";
import { json, requestAs, type TestUser } from "./helpers";
import type { Scene, SceneObjectInput, SceneOp } from "../../shared/scene";
import { primitiveDefaults, primitiveGroup } from "../../shared/blockout-geometry";

export function primitive(
  kind: string,
  id = kind,
  overrides: Partial<SceneObjectInput> = {},
): SceneObjectInput {
  const { size, params } = primitiveDefaults(kind, 2, 2);
  return {
    id,
    parentId: null,
    name: id,
    group: primitiveGroup(kind),
    role: "",
    kind,
    params,
    position: { x: 0, y: size.height / 2, z: 0 },
    size,
    rotation: { x: 0, y: 0, z: 0 },
    status: "blockout",
    asset: null,
    material: null,
    notes: null,
    visible: true,
    locked: false,
    ...overrides,
  };
}

export async function createScene(
  user: TestUser,
  options: {
    title?: string;
    category?: string;
    discipline?: string;
    bounds?: { width: number; depth: number; height: number };
  } = {},
): Promise<Scene> {
  const p = await requestAs(
    user,
    "/api/projects",
    json("POST", {
      title: options.title ?? "Orbital Opera",
      category: options.category ?? "stage-design",
      chatType: "concept",
      spatialConstraints: { width: 24, depth: 18, height: 12 },
    }),
  );
  expect(p.status).toBe(201);
  const projectId = ((await p.json()) as { id: string }).id;
  const s = await requestAs(
    user,
    `/api/projects/${projectId}/scenes`,
    json("POST", {
      title: options.title ?? "Orbital Opera, main stage",
      ...(options.discipline ? { discipline: options.discipline } : {}),
      ...(options.bounds ? { bounds: options.bounds } : {}),
    }),
  );
  expect(s.status).toBe(201);
  return (await s.json()) as Scene;
}

export async function getScene(user: TestUser, id: string) {
  const res = await requestAs(user, `/api/scenes/${id}`);
  expect(res.status).toBe(200);
  return (await res.json()) as Scene;
}

/** Post a batch at the scene's current revision. */
export async function edit(user: TestUser, id: string, ops: SceneOp[] | unknown[]) {
  const scene = await getScene(user, id);
  return requestAs(
    user,
    `/api/scenes/${id}/ops`,
    json("POST", { baseRevision: scene.revision, ops }),
  );
}
