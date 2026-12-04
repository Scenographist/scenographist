import { expect } from "vitest";
import { registerUser, requestAs, json, type TestUser } from "./helpers";
import type { Discipline, Scene, SceneObject, SceneObjectInput } from "../../shared/scene";

export function input(
  id: string,
  over: Partial<SceneObjectInput> = {},
): SceneObjectInput {
  return {
    id,
    parentId: null,
    name: id,
    group: "set",
    role: "",
    kind: "box",
    params: {},
    position: { x: 0, y: 0.5, z: 0 },
    size: { width: 1, height: 1, depth: 1 },
    rotation: { x: 0, y: 0, z: 0 },
    status: "blockout",
    asset: null,
    material: null,
    notes: null,
    visible: true,
    locked: false,
    ...over,
  };
}
export const obj = (
  id: string,
  over: Partial<SceneObject> = {},
): SceneObject => ({ ...input(id), provenance: "exact", ...over });

export async function sceneFor(
  email: string,
  discipline: Discipline,
  bounds = { width: 24, depth: 18, height: 12 },
) {
  const user = await registerUser(email);
  const p = await requestAs(
    user,
    "/api/projects",
    json("POST", { title: "Lens test", category: "stage-design", chatType: "concept" }),
  );
  const projectId = ((await p.json()) as { id: string }).id;
  const s = await requestAs(
    user,
    `/api/projects/${projectId}/scenes`,
    json("POST", { title: "Lens scene", discipline, bounds }),
  );
  expect(s.status).toBe(201);
  return { user, projectId, scene: (await s.json()) as Scene };
}
export async function ops(user: TestUser, scene: Scene, operations: unknown[], revision = scene.revision) {
  return requestAs(
    user,
    `/api/scenes/${scene.id}/ops`,
    json("POST", { baseRevision: revision, ops: operations }),
  );
}
export async function read(user: TestUser, id: string) {
  return (await (await requestAs(user, `/api/scenes/${id}`)).json()) as Scene;
}
