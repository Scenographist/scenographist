/**
 * Command rail routes (#11). Propose reads the request by fixed rules, asks a
 * model only where one may run, and is rate-limited like /api/generate; recheck
 * says what a waiting proposal means on the scene as it is now, and writes
 * nothing; apply re-plans and prices on the server; undo reverses the command's
 * batch from the #3 log. Another user's ids return 404.
 */
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { parseBody } from "./projects";
import { countRequest, rateLimit } from "../middleware/rateLimit";
import { historyQuery } from "../db/history";
import { ownedScene, sceneRequest } from "../services/scene";
import { workspaceApproval, workspacePreviewInput } from "../../shared/workspace-edit";
import { bodyLimit } from "hono/body-limit";
import {
  applyCommand,
  defaultCommandModel,
  listCommands,
  pageCommands,
  proposeCommand,
  undoCommand,
  type CommandModel,
} from "../services/sceneCommands";
import { noteUndone } from "../services/sessionRequests";
import { shownPriceSchema } from "../services/job-credits";
import { recheckProposal } from "../services/proposalRecheck";
import { toolCallSchema } from "../../shared/scene-tools";

const instruction = z.string().trim().min(1).max(2000);
const objectIds = z.array(z.string().min(1).max(100)).max(50).optional();
const proposeSchema = z
  .object({
    instruction,
    /** Objects picked in the text with @, or as the answer to "which one?". */
    mentions: objectIds,
    /** Objects selected in the Studio: what "it" means. */
    selection: objectIds,
  })
  .strict();
/** A waiting proposal, as propose answered it. */
const recheckSchema = proposeSchema
  .extend({
    calls: z.array(toolCallSchema).min(1).max(50),
    reader: z.enum(["rules", "model"]),
    baseRevision: z.number().int().nonnegative(),
  })
  .strict();
const applySchema = z
  .object({
    instruction,
    calls: z.array(toolCallSchema).min(1).max(50),
    // Optional so a tab opened before this release can still apply.
    guard: z
      .object({ operationId: z.string().uuid(), baseRevision: z.number().int().nonnegative() })
      .strict()
      .optional(),
    /** What the preview showed for each paid call, in order. */
    prices: z.array(shownPriceSchema).max(50).optional(),
  })
  .strict();
const empty = z.object({}).strict();
const body = async (c: { req: { json: () => Promise<unknown> } }) =>
  (await c.req.json().catch(() => ({}))) ?? {};

export function createCommandRoutes(model: CommandModel = defaultCommandModel) {
  const commands = new Hono<AppEnv>();
  commands.use("/api/scenes/:id/commands/propose", rateLimit("RL_GENERATION"));
  const workspace = "/api/scenes/:id/workspace-edit";
  commands.use(`${workspace}/*`, bodyLimit({ maxSize: 4096 }));
  commands.post(`${workspace}/preview`, async c => sceneRequest(
    c.env, c.get("userId"), c.req.param("id"), "/workspace-edit/preview", "POST",
    await parseBody(await c.req.json().catch(() => null), workspacePreviewInput),
  ));
  for (const action of ["apply", "cancel", "undo"] as const) {
    commands.post(`${workspace}/${action}`, async c => sceneRequest(
      c.env, c.get("userId"), c.req.param("id"), `/workspace-edit/${action}`, "POST",
      await parseBody(await c.req.json().catch(() => null), workspaceApproval),
    ));
  }


  commands.post("/api/scenes/:id/commands/propose", async (c) => {
    const input = await parseBody(await c.req.json().catch(() => null), proposeSchema);
    await ownedScene(c.env.DB, c.req.param("id"), c.get("userId"));
    return c.json(await proposeCommand(c.env, c.get("userId"), c.req.param("id"), input, model, c.req.raw.signal));
  });

  commands.post("/api/scenes/:id/commands/recheck", async (c) => {
    const input = await parseBody(await c.req.json().catch(() => null), recheckSchema);
    await ownedScene(c.env.DB, c.req.param("id"), c.get("userId"));
    return c.json(await recheckProposal(c.env, c.get("userId"), c.req.param("id"), input));
  });

  commands.post("/api/scenes/:id/commands/apply", async (c) => {
    const input = await parseBody(await c.req.json().catch(() => null), applySchema);
    await ownedScene(c.env.DB, c.req.param("id"), c.get("userId"));
    const applied = await applyCommand(c.env, c.get("userId"), c.req.param("id"), input, {
      admit: () => countRequest(c, "RL_GENERATION"),
    });
    return c.json(applied, applied.replayed ? 200 : 201);
  });

  commands.get("/api/scenes/:id/commands", async (c) => {
    const { limit, cursor } = await parseBody(c.req.query(), historyQuery);
    await ownedScene(c.env.DB, c.req.param("id"), c.get("userId"));
    if (limit) return c.json(await pageCommands(c.env, c.get("userId"), c.req.param("id"), { limit, cursor }));
    return c.json({ commands: await listCommands(c.env, c.get("userId"), c.req.param("id")) });
  });

  commands.post("/api/commands/:id/undo", async (c) => {
    await parseBody(await body(c), empty);
    const undone = await undoCommand(c.env, c.get("userId"), c.req.param("id")), { id, sessionId } = undone.command;
    if (sessionId) await noteUndone(c.env, c.get("userId"), sessionId, id);
    return c.json(undone);
  });
  return commands;
}
