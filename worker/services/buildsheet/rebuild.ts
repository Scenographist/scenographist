/**
 * "Rebuild as exact geometry" (#24): replace an object, through the validated
 * scene-graph write path, with a stepped_platform whose sizes the designer
 * entered. No provenance is sent: the Durable Object derives "exact" because
 * the batch origin is "drawn" and the new object carries no generated asset.
 */
import { z } from "zod";
import type { Env } from "../../env";
import type { SceneObjectInput, SceneOp } from "../../../shared/scene";
import { writeScene } from "../scene";
import { badRequest } from "../../lib/errors";
import { findObject, loadScene } from "./sheet";
import { steppedPlatformProblem } from "./templates";

const metres = z.number().finite().positive().max(10000);
export const rebuildSchema = z
  .object({
    size: z.object({ width: metres, depth: metres, height: metres }).strict(),
    steps: z.number().int().min(1).max(50),
    treadDepth: metres,
    riserHeight: metres,
    thickness: z.number().finite().positive().max(0.2),
  })
  .strict();
export type RebuildInput = z.infer<typeof rebuildSchema>;

/** Returns the Durable Object's response; a non-2xx response is passed through unchanged. */
export async function rebuildExact(
  env: Env,
  userId: string,
  sceneId: string,
  objectId: string,
  input: RebuildInput,
) {
  const problem = steppedPlatformProblem(input);
  if (problem) throw badRequest(problem);
  const scene = await loadScene(env, userId, sceneId);
  const old = findObject(scene, objectId);
  const floor = old.position.y - old.size.height / 2;
  const object: SceneObjectInput = {
    id: old.id,
    parentId: old.parentId,
    name: old.name,
    group: old.group,
    role: old.role,
    kind: "stepped_platform",
    params: {
      steps: input.steps,
      treadDepth: input.treadDepth,
      riserHeight: input.riserHeight,
      thickness: input.thickness,
    },
    position: { x: old.position.x, y: floor + input.size.height / 2, z: old.position.z },
    size: input.size,
    rotation: old.rotation,
    status: old.status,
    // The generated mesh is not carried over: the rebuilt piece is drawn geometry.
    asset: null,
    material: old.material,
    notes: old.notes,
    visible: old.visible,
    locked: old.locked,
  };
  const ops: SceneOp[] = [
    { type: "remove", id: old.id },
    { type: "add", object },
  ];
  return writeScene(env, userId, sceneId, { baseRevision: scene.revision, ops }, "build-sheet", "drawn");
}
