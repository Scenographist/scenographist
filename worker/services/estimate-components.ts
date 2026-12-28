import type { Env } from "../env";
import type { ProjectEstimate } from "../../shared/project-estimates";
import { revisionComponents } from "../../shared/revision-components";
import { badRequest } from "../lib/errors";
import { ownedScene } from "./scene";
import { ownedTake } from "./takes";

/** An estimate can only name components that its own project's take really holds (#572). */
export async function requireTakeComponents(env: Env, userId: string, projectId: string, { take, lines }: ProjectEstimate) {
  if (!take) return;
  const frozen = await ownedTake(env, userId, take.takeId);
  const scene = await ownedScene(env.DB, frozen.scene_id, userId);
  if (frozen.scene_id !== take.sceneId || scene.project_id !== projectId) throw badRequest("That take belongs to another scene or project");
  const known = new Set(revisionComponents(JSON.parse(frozen.snapshot)).map(component => component.id));
  const missing = lines.filter(line => line.componentId !== undefined && !known.has(line.componentId));
  if (missing.length) throw badRequest(`Take ${frozen.number} has no such piece: ${missing.slice(0, 3).map(line => line.label).join(", ")}`);
}
