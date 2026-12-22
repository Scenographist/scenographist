import { z } from "zod";
import { vectorSchema, type Scene, type SceneOp } from "../scene";
import { fixtureParamsSchema } from "../lens/stage/schema";
import { canonicalJson, sha256Hex } from "./take-publication";

const observation = z.object({
  fixtureId: z.string().min(1).max(100),
  sourceDigest: z.string().regex(/^[a-f0-9]{64}$/),
  focusMm: vectorSchema,
}).strict();

/** Prepare the one selected returned focus change. Keep mount, fixture mode, patch and geometry with the current scene. */
export async function prepareMvrFocusReturn(sent: Scene, current: Scene, returned: unknown, trustedSourceDigest: string, expectedRevision: number) {
  const proposed = observation.parse(returned);
  if (await sha256Hex(canonicalJson(sent)) !== trustedSourceDigest || proposed.sourceDigest !== trustedSourceDigest)
    throw new Error("MVR return does not match the sent fixture scene");
  if (sent.id !== current.id || sent.projectId !== current.projectId || current.revision !== expectedRevision)
    throw new Error("MVR focus approval is stale or belongs to another scene");
  const before = sent.objects.filter(o => o.id === proposed.fixtureId && o.kind === "fixture");
  const now = current.objects.filter(o => o.id === proposed.fixtureId && o.kind === "fixture");
  if (before.length !== 1 || now.length !== 1 || now[0].locked || !now[0].visible) throw new Error("Returned fixture identity needs review");
  const a = fixtureParamsSchema.parse(before[0].params), b = fixtureParamsSchema.parse(now[0].params);
  if (a.type !== b.type || a.mode !== b.mode || a.positionId !== b.positionId ||
    canonicalJson(a.authoredDmx ?? null) !== canonicalJson(b.authoredDmx ?? null) ||
    canonicalJson(before[0].position) !== canonicalJson(now[0].position) ||
    canonicalJson(before[0].rotation) !== canonicalJson(now[0].rotation))
    throw new Error("Fixture mounting or definition changed; review the return in the new frame");
  const focus = { x: proposed.focusMm.x / 1000, y: proposed.focusMm.z / 1000, z: -proposed.focusMm.y / 1000 };
  const value = canonicalJson(focus);
  if (value === canonicalJson(b.focus)) return { baseRevision: current.revision, ops: [] };
  if (canonicalJson(a.focus) !== canonicalJson(b.focus)) throw new Error("The current focus has changed since issue");
  const op: SceneOp = { type: "set params", id: now[0].id, params: { ...now[0].params, focus } };
  return { baseRevision: current.revision, ops: [op] };
}
