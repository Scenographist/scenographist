/**
 * Checks a waiting proposal against the scene as it is now. It writes nothing
 * and calls no model.
 *
 * A proposal holds final values ("move to y 7.5"), not the request ("lower it by
 * 1.5 m"), so its calls alone cannot show that it still means the same. Words
 * read by rules are read again. A model's reading cannot be repeated here, so it
 * stands only while nothing it is about was edited.
 */
import type { Env } from "../env";
import { badRequest } from "../lib/errors";
import { readScene } from "./takes";
import {
  opTarget,
  planCommands,
  planContext,
  proposeByRules,
  sceneLog,
  type BlockedRow,
  type CommandRequest,
  type OperationRow,
  type PlanRow,
} from "./sceneCommands";
import { canonicalJson } from "../../shared/export/take-publication";
import type { Scene, SceneLog, SceneOp } from "../../shared/scene";
import { callTarget, type ToolCall } from "../../shared/scene-tools";

const PICK_GONE = "An object you picked is no longer in the scene. Ask again.";
const WHICH = "More than one object fits these words now. Ask again and pick one.";
const EDITED = "An object this proposal is about was edited since. Ask again.";
const NO_FIT = "These words no longer give a possible change. Ask again.";
const MANY = "Many changes since then";

export interface WaitingProposal extends CommandRequest {
  calls: ToolCall[];
  reader: "rules" | "model";
  baseRevision: number;
}
interface Verdict {
  /** `same`: it still fits. `new`: the words now give another result. `lost`: the scene refuses it. `ask-again`: this cannot be judged. */
  answer: "same" | "new" | "lost" | "ask-again";
  /** Why there is nothing to apply; null with `same` and `new`. */
  message: string | null;
  /** What can be applied now, with fresh before and after values. */
  rows: PlanRow[];
}
export interface ProposalRecheck extends Verdict {
  /** The scene revision this answer is about. */
  revision: number;
  edits: {
    /** Set instead of `list` when the scene no longer keeps every edit since the proposal. */
    message: string | null;
    list: {
      revision: number;
      time: string;
      source: string;
      /** `objectName` is the name now, and null for a removed object or a scene setting. */
      changes: { objectId: string | null; objectName: string | null; op: SceneOp }[];
    }[];
  };
}

const lost = (message: string): Verdict => ({ answer: "lost", message, rows: [] });
const askAgain = (message: string): Verdict => ({ answer: "ask-again", message, rows: [] });
const isBlocked = (row: PlanRow): row is BlockedRow => row.kind === "blocked";
/** An object, and the part of it when only that changes. */
const touched = (op: SceneOp) =>
  [opTarget(op), op.type === "set material" ? op.partId : null].filter((id): id is string => !!id);

function recheckRules(scene: Scene, input: WaitingProposal): Verdict {
  // The rules propose one change at most.
  const { rows, message } = proposeByRules(scene, input);
  const [row] = rows;
  if (!row) return askAgain(message ?? NO_FIT);
  if (row.kind === "choice") return askAgain(WHICH);
  const same = canonicalJson([row.call]) === canonicalJson(input.calls);
  // Without the picked object the same words can fall on another one, which nobody asked for.
  const picks = [...(input.mentions ?? []), ...(input.selection ?? [])];
  if (!same && picks.some((id) => !scene.objects.some((o) => o.id === id))) return askAgain(PICK_GONE);
  if (isBlocked(row)) return lost(row.reason);
  return { answer: same ? "same" : "new", message: null, rows };
}

export async function recheckProposal(env: Env, userId: string, sceneId: string, input: WaitingProposal): Promise<ProposalRecheck> {
  const scene = await readScene(env, userId, sceneId);
  // An edit saved between the two reads is not in this scene.
  const log = (await sceneLog(env, userId, sceneId, input.baseRevision)).filter((entry) => entry.revision <= scene.revision);
  const complete = log.length === scene.revision - input.baseRevision;
  const stored = planCommands(scene, input.calls, null, await planContext(env, userId, scene, input.calls));
  if (stored.discarded) throw badRequest("A proposed call does not match its tool");

  const judge = (): Verdict => {
    const refused = stored.rows.filter(isBlocked);
    const missing = refused.find((row) => callTarget(row.call.input) === row.objectId && !scene.objects.some((o) => o.id === row.objectId));
    if (missing) return lost(missing.reason);
    if (input.reader === "rules") return recheckRules(scene, input);
    if (refused.length) return lost(refused[0].reason);
    if (!complete) return askAgain(`${MANY}. Ask again.`);
    const about = new Set([
      ...(input.mentions ?? []),
      ...(stored.rows as OperationRow[]).flatMap((row) => (row.op ? touched(row.op) : [row.objectId])),
    ]);
    if (log.some((entry) => entry.ops.some((op) => touched(op).some((id) => about.has(id))))) return askAgain(EDITED);
    return { answer: "same", message: null, rows: stored.rows };
  };

  const names = new Map(scene.objects.map((o) => [o.id, o.name]));
  const edit = ({ revision, time, source, ops }: SceneLog) => ({
    revision, time, source,
    changes: ops.map((op) => ({ objectId: opTarget(op), objectName: names.get(opTarget(op) ?? "") ?? null, op })),
  });
  return {
    revision: scene.revision,
    ...judge(),
    edits: complete ? { message: null, list: log.map(edit) } : { message: MANY, list: [] },
  };
}
