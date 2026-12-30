import { assertGeneration } from "../services/switches";
import { requireEntitlement } from "../services/entitlements";
import { liveScene } from "../db/deleted";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import {
  createBreakdownSchema,
  manualBreakdownSchema,
  deterministicBreakdownSchema,
  MANUAL_BREAKDOWN_MODEL,
  patchBreakdownSchema,
  confirmBreakdownSchema,
  normalizeBreakdownRows,
  layoutBreakdown,
  breakdownSummary,
  type Breakdown,
} from "../../shared/breakdown";
import { ASSUMED_SIZES_KEY, marksFromRows } from "../../shared/assumed-sizes";
import { validateScene, type Scene } from "../../shared/scene";
import { proposalIssues } from "../../shared/breakdown-proposal";
import { parseBody, ownedProject } from "./projects";
import { createScene } from "./scenes";
import { sceneRequest, writeScene } from "../services/scene";
import { ensureFirstTake } from "../services/takes";
import { ApiError, capabilityRefused } from "../lib/errors";
import { toBreakdown, type BreakdownRowRecord } from "../db/rows";
import {
  runBreakdown,
  breakdownPrice,
  breakdownJob,
  breakdownProvider,
  recoverBreakdown,
  assertBreakdownModel,
  breakdownDispatch,
  BREAKDOWN_MODEL,
  BREAKDOWN_VISION_MODEL,
  type BreakdownModel,
} from "../services/breakdown";
import { CREDIT } from "../services/pricing";
import { callReserved, confirmCall } from "../services/job-credits";
import { canonicalJson } from "../../shared/export/take-publication";
import { paidAction } from "./dress";
import { rateLimit } from "../middleware/rateLimit";
import { validateBreakdownReferences } from "../services/breakdown-references";
import { DETERMINISTIC_BREAKDOWN, deterministicBreakdown } from "../../shared/deterministic-breakdown";
async function ownedRecord(db: D1Database, id: string, userId: string) {
  const row = await db
    .prepare("SELECT * FROM breakdowns WHERE id=? AND user_id=?")
    .bind(id, userId)
    .first<BreakdownRowRecord>();
  if (!row) throw new ApiError(404, "Breakdown not found");
  return row;
}
async function ownedBreakdown(db: D1Database, id: string, userId: string) {
  return toBreakdown(await ownedRecord(db, id, userId));
}
/** Read, first recovering a run or confirmation an interrupted process left working. */
async function readBreakdown(env: AppEnv["Bindings"], id: string, userId: string) {
  const record = await ownedRecord(env.DB, id, userId);
  if (await recoverBreakdown(env, record)) return ownedBreakdown(env.DB, id, userId);
  return toBreakdown(record);
}
/**
 * A draft another session edited after this client read it. Both PATCH and
 * confirm take the updatedAt the client reviewed (optional, for older clients)
 * and refuse before writing anything when the draft has moved on.
 */
function assertUnchanged(current: Breakdown, expected: string | undefined) {
  if (expected !== undefined && expected !== current.updatedAt)
    throw new ApiError(
      409,
      "This draft changed after you reviewed it, for example in another tab. Reload it and review again; nothing was confirmed or saved.",
      { reason: "draft_changed", breakdownId: current.id, updatedAt: current.updatedAt },
    );
}
/** A draft's next updatedAt, strictly later than the last, so two edits in one millisecond still differ. */
function nextStamp(previous: string) {
  const now = Date.now(), last = Date.parse(previous);
  return new Date(Number.isFinite(last) && now <= last ? last + 1 : now).toISOString();
}
/** Opening a stored draft never depends on the price table: a model that is no longer sold has no current price (#453). */
function storedPrice(b: Breakdown) {
  if (b.modelId === MANUAL_BREAKDOWN_MODEL || b.modelId === DETERMINISTIC_BREAKDOWN)
    return { state: "known" as const, credits: 0, usd: 0, unit: CREDIT.name, minutes: 0, model: b.modelId, readsImages: false, imagesNote: null };
  try {
    return breakdownPrice(b.referenceKeys.length);
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    return { state: "unavailable" as const, reason: "price_missing" as const, model: b.modelId };
  }
}
const response = (b: Breakdown) => ({
  ...b,
  summary: breakdownSummary(b.rows, b.fixedDimensions),
  price: storedPrice(b),
  /** What blocks preview in the stored proposal; empty when there is none or it is valid. */
  proposalIssues: b.proposal ? proposalIssues(b.proposal, b.brief, b.rows.length) : [],
});
export function createBreakdownRoutes(model?: BreakdownModel) {
  const routes = new Hono<AppEnv>();
  /**
   * A deployment without the AI binding cannot run a breakdown (named
   * environments omit it until the owner approves one). Refuse before a run is
   * stored or quoted, with the reason GET /api/capabilities already reports,
   * instead of a failed run that says to retry. An injected model (tests) runs.
   */
  const assertModel = (env: AppEnv["Bindings"], referenceCount: number) => {
    if (!model && !env.AI)
      throw capabilityRefused(
        "Brief breakdown is not configured on this deployment; no run was started",
        "analysis.breakdown",
        "binding_missing",
      );
    // Same list and policy the dispatch guard applies, checked once the
    // binding exists so an absent binding keeps its own reason.
    if (!model) {
      const { id, role } = breakdownDispatch(referenceCount);
      assertBreakdownModel(id, role);
    }
  };
  /** Price before any call: ?references=n prices a brief with n reference images. */
  routes.get("/api/breakdowns/price", (c) => {
    const n = Number(c.req.query("references") ?? 0);
    if (!Number.isInteger(n) || n < 0 || n > 6)
      throw new ApiError(400, "references must be a whole number from 0 to 6");
    return c.json(breakdownPrice(n));
  });
  /**
   * A draft written by hand (#6): no binding, no model call, no quote. Rows,
   * header and proposal go through the same validation as a model's, and the
   * draft is then edited and confirmed like any other.
   */
  const storeFree = async (c: Context<AppEnv>, input: z.infer<typeof manualBreakdownSchema>, creationRequest: string, modelId = MANUAL_BREAKDOWN_MODEL) => {
    const userId = c.get("userId");
    await ownedProject(c.env.DB, input.projectId, userId);
    const replay = async () => input.requestId ? c.env.DB.prepare('SELECT id,creation_request FROM breakdowns WHERE user_id=? AND request_id=?')
      .bind(userId,input.requestId).first<{id:string;creation_request:string}>() : null;
    const existing = await replay();
    if (existing) {
      if (existing.creation_request !== creationRequest) throw new ApiError(409, 'This draft request changed; retry its original inputs');
      return c.json(response(await ownedBreakdown(c.env.DB, existing.id, userId)), 200);
    }
    let rows;
    try {
      rows = normalizeBreakdownRows(input.rows, input.brief, input.fixedDimensions);
    } catch (e) {
      throw new ApiError(400, e instanceof Error ? e.message : "Invalid rows");
    }
    if (input.proposal) {
      const issues = proposalIssues(input.proposal, input.brief, rows.length);
      if (issues.length) throw new ApiError(422, "The proposal refers to rooms or rows that do not exist", issues);
    }
    const id = `breakdown-${crypto.randomUUID()}`,
      time = new Date().toISOString();
    await c.env.DB.prepare(
      "INSERT INTO breakdowns(id,user_id,project_id,brief,discipline,fixed_dimensions,reference_keys,header,rows,proposal,status,model_id,quoted_credits,created_at,updated_at,request_id,creation_request) VALUES(?,?,?,?,?,?,'[]',?,?,?,'draft',?,0,?,?,?,?) ON CONFLICT(user_id,request_id) WHERE request_id IS NOT NULL DO NOTHING",
    )
      .bind(
        id, userId, input.projectId, input.brief, input.discipline,
        input.fixedDimensions ? JSON.stringify(input.fixedDimensions) : null,
        JSON.stringify(input.header ?? { period: "", mood: "", palette: [], performerCount: 0 }),
        JSON.stringify(rows),
        input.proposal ? JSON.stringify(input.proposal) : null,
        modelId, time, time, input.requestId ?? null, input.requestId ? creationRequest : null,
      )
      .run();
    const stored = await replay();
    if (stored && stored.creation_request !== creationRequest) throw new ApiError(409, 'This draft request changed; retry its original inputs');
    return c.json(response(await ownedBreakdown(c.env.DB, stored?.id ?? id, userId)), stored && stored.id !== id ? 200 : 201);
  };
  routes.post("/api/breakdowns/manual", async c => {
    const input = await parseBody(await c.req.json().catch(() => null), manualBreakdownSchema);
    return storeFree(c,input,JSON.stringify(input));
  });
  routes.post("/api/breakdowns/deterministic", async c => {
    const input = await parseBody(await c.req.json().catch(() => null), deterministicBreakdownSchema);
    let parsed;
    try { parsed = deterministicBreakdown(input.brief); }
    catch (error) { throw new ApiError(422,error instanceof Error ? error.message : 'Invalid explicit recipe'); }
    return storeFree(c,{...input,...parsed},JSON.stringify(input),DETERMINISTIC_BREAKDOWN);
  });
  routes.post("/api/breakdowns", rateLimit("RL_GENERATION"), async (c) => {
    const { prices, operationId, ...input } = await parseBody(
        await c.req.json().catch(() => null),
        createBreakdownSchema.merge(paidAction),
      ),
      userId = c.get("userId");
    await ownedProject(c.env.DB, input.projectId, userId);
    assertModel(c.env, input.referenceKeys.length);
    await assertGeneration(c.env, userId, breakdownProvider(input.referenceKeys.length));
    await requireEntitlement(c.env, userId, "generation.kinds", "breakdown");
    const callId = await confirmCall(userId, "create", breakdownJob(input.referenceKeys.length), { prices, operationId });
    await validateBreakdownReferences(c.env, userId, input.referenceKeys);
    // One action, one breakdown: the same operation always names the same one.
    const id = `breakdown-${callId ?? crypto.randomUUID()}`,
      time = new Date().toISOString();
    const stored = await c.env.DB.prepare(
      "INSERT INTO breakdowns(id,user_id,project_id,brief,discipline,fixed_dimensions,reference_keys,header,status,model_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,'working',?,?,?) ON CONFLICT(id) DO NOTHING",
    )
      .bind(
        id,
        userId,
        input.projectId,
        input.brief,
        input.discipline,
        input.fixedDimensions ? JSON.stringify(input.fixedDimensions) : null,
        JSON.stringify(input.referenceKeys),
        JSON.stringify({
          period: "",
          mood: "",
          palette: [],
          performerCount: 0,
        }),
        breakdownProvider(input.referenceKeys.length) === "workersai-vision"
          ? BREAKDOWN_VISION_MODEL
          : BREAKDOWN_MODEL,
        time,
        time,
      )
      .run();
    if (!stored.meta.changes) {
      const first = await ownedBreakdown(c.env.DB, id, userId);
      const asked = (b: typeof input | Breakdown) =>
        canonicalJson([b.projectId, b.brief, b.discipline, b.referenceKeys, b.fixedDimensions ?? null]);
      if (asked(first) !== asked(input))
        throw new ApiError(409, "This confirmation was already used for a different request.", { reason: "operation_reused" });
      return c.json(response(first), 200);
    }
    await runBreakdown(c.env, id, model, callId);
    return c.json(response(await ownedBreakdown(c.env.DB, id, userId)), 201);
  });
  /**
   * Run a failed breakdown again with its stored brief. One run at a time: the
   * row moves from failed to working before the model is called, so a double
   * click or a second tab gets 409 and is not charged twice.
   */
  routes.post("/api/breakdowns/:id/retry", rateLimit("RL_GENERATION"), async (c) => {
    const agreed = await parseBody(await c.req.json().catch(() => ({})), paidAction);
    const userId = c.get("userId"),
      current = await readBreakdown(c.env, c.req.param("id"), userId);
    if (current.status !== "failed")
      throw new ApiError(409, "Only a failed breakdown can be retried");
    assertModel(c.env, current.referenceKeys.length);
    await assertGeneration(c.env, userId, breakdownProvider(current.referenceKeys.length));
    await requireEntitlement(c.env, userId, "generation.kinds", "breakdown");
    const callId = await confirmCall(userId, current.id, breakdownJob(current.referenceKeys.length), agreed);
    // The same action again: it ran, and ended as the row says.
    if (callId && (await callReserved(c.env, userId, callId))) return c.json(response(current));
    const claimed = await c.env.DB.prepare(
      "UPDATE breakdowns SET status='working', error=NULL, updated_at=? WHERE id=? AND user_id=? AND status='failed'",
    )
      .bind(new Date().toISOString(), current.id, userId)
      .run();
    if (!claimed.meta.changes) throw new ApiError(409, "The breakdown is already running");
    await runBreakdown(c.env, current.id, model, callId);
    return c.json(response(await ownedBreakdown(c.env.DB, current.id, userId)));
  });
  routes.get("/api/breakdowns/:id", async (c) =>
    c.json(response(await readBreakdown(c.env, c.req.param("id"), c.get("userId")))),
  );
  routes.patch("/api/breakdowns/:id", async (c) => {
    const record = await ownedRecord(
      c.env.DB,
      c.req.param("id"),
      c.get("userId"),
    );
    const current = toBreakdown(record);
    if (current.status !== "draft")
      throw new ApiError(409, "Only a draft breakdown can be edited");
    const body = await parseBody(
      await c.req.json().catch(() => null),
      patchBreakdownSchema,
    );
    let rows = current.rows;
    if (body.rows)
      try {
        rows = normalizeBreakdownRows(
          body.rows,
          current.brief,
          current.fixedDimensions,
        );
      } catch (e) {
        throw new ApiError(
          400,
          e instanceof Error ? e.message : "Invalid rows",
        );
      }
    const header = body.header ?? current.header;
    const proposal = body.proposal ?? current.proposal;
    // An edited proposal is stored only when every reference resolves. A rows
    // edit alone may leave the stored proposal pointing at a removed row: it is
    // kept, reported in proposalIssues, and blocks confirmation until fixed.
    if (body.proposal) {
      const issues = proposalIssues(body.proposal, current.brief, rows.length);
      if (issues.length) throw new ApiError(422, "The proposal refers to rooms or rows that do not exist", issues);
    }
    // An edit that leaves the draft as it is writes nothing and keeps updatedAt:
    // another tab's review stays valid, and a retried edit that already landed
    // (its stamp now old) succeeds instead of reading as a conflict.
    if (
      JSON.stringify(rows) === JSON.stringify(current.rows) &&
      JSON.stringify(header) === JSON.stringify(current.header) &&
      JSON.stringify(proposal) === JSON.stringify(current.proposal)
    )
      return c.json(response(current));
    assertUnchanged(current, body.expectedUpdatedAt);
    const update = await c.env.DB.prepare(
      "UPDATE breakdowns SET rows=?,header=?,proposal=?,updated_at=? WHERE id=? AND user_id=? AND status='draft' AND rows=? AND header=? AND proposal IS ?",
    )
      .bind(
        JSON.stringify(rows),
        JSON.stringify(header),
        proposal ? JSON.stringify(proposal) : null,
        nextStamp(current.updatedAt),
        current.id,
        c.get("userId"),
        record.rows,
        record.header,
        record.proposal ?? null,
      )
      .run();
    if (!update.meta.changes)
      throw new ApiError(409, "Breakdown changed; reload");
    return c.json(
      response(await ownedBreakdown(c.env.DB, current.id, c.get("userId"))),
    );
  });
  routes.post("/api/breakdowns/:id/confirm", async (c) => {
    const body = await parseBody(
      await c.req.json().catch(() => null),
      confirmBreakdownSchema,
    );
    const current = await readBreakdown(c.env, c.req.param("id"), c.get("userId")),
      userId = c.get("userId");
    // Deleted but recoverable: the link is still there and the scene cannot be opened until it is restored.
    if (current.status === "confirmed" && current.sceneId &&
      !(await c.env.DB.prepare(`SELECT ${liveScene("s.id")} AS live FROM scenes s WHERE s.id = ? AND s.user_id = ?`).bind(current.sceneId, userId).first<number>("live")))
      throw new ApiError(409, "This breakdown was already confirmed. Its scene is in Recently deleted; restore it there.");
    if (current.status === "confirmed" && current.sceneId) {
      await ensureFirstTake(c.env, userId, current.sceneId);
      return sceneRequest(c.env, userId, current.sceneId, "/snapshot");
    }
    // Its scene was deleted after confirmation (scene_id is cleared). It is never rebuilt.
    if (current.status === "confirmed")
      throw new ApiError(
        409,
        "This breakdown was already confirmed and its scene has since been deleted. It is not rebuilt; start a new breakdown from the brief.",
      );
    if (current.status !== "draft")
      throw new ApiError(409, "Breakdown must be a draft before confirmation");
    // After the confirmed cases, so a retry after a lost acknowledgement still opens its scene.
    assertUnchanged(current, body.expectedUpdatedAt);
    // A proposal whose references no longer resolve (for example after a rows
    // edit removed a placed row) is never previewed or built.
    if (current.proposal) {
      const issues = proposalIssues(current.proposal, current.brief, current.rows.length);
      if (issues.length) throw new ApiError(422, "Fix the room proposal before confirming", issues);
    }
    let layout;
    try {
      layout = layoutBreakdown(current.rows, current.fixedDimensions);
    } catch (e) {
      throw new ApiError(
        422,
        e instanceof Error ? e.message : "Could not place objects",
      );
    }
    // Without a given room, its size was worked out from the parts: nobody gave it.
    const marks = marksFromRows(
      current.rows,
      layout.objects.map((o) => o.id),
      current.fixedDimensions ? {} : layout.bounds,
    );
    const check: Scene = {
      id: "pending",
      projectId: current.projectId,
      title: "Draft",
      discipline: current.discipline,
      revision: 0,
      settings: marks ? { [ASSUMED_SIZES_KEY]: marks } : {},
      bounds: layout.bounds,
      objects: layout.objects.map((o) => ({ ...o, provenance: "exact" })),
    };
    const violations = validateScene(check);
    if (violations.length)
      throw new ApiError(
        422,
        "Objects do not fit inside the footprint",
        violations,
      );
    const claimed = await c.env.DB.prepare(
      "UPDATE breakdowns SET status='working', updated_at=? WHERE id=? AND user_id=? AND status='draft' AND rows=? AND header=? AND proposal IS ?",
    )
      .bind(
        new Date().toISOString(), current.id, userId,
        JSON.stringify(current.rows), JSON.stringify(current.header),
        current.proposal ? JSON.stringify(current.proposal) : null,
      )
      .run();
    if (!claimed.meta.changes)
      throw new ApiError(
        409, "Breakdown changed or confirmation is already running; reload and retry",
      );
    let sceneId: string | undefined;
    try {
      const scene = await createScene(c.env, userId, current.projectId, {
        title: body.title
          ?? (current.header.period
            ? `${current.header.period} scene`
            : current.brief.slice(0, 80)),
        discipline: current.discipline,
        bounds: layout.bounds,
      });
      sceneId = scene.id;
      // Recorded before the objects are written, so a crash after this point
      // is finished or rolled back from the scene (recoverBreakdown).
      await c.env.DB.prepare("UPDATE breakdowns SET scene_id=? WHERE id=? AND user_id=?")
        .bind(scene.id, current.id, userId)
        .run();
      const result = await writeScene(
        c.env,
        userId,
        scene.id,
        {
          baseRevision: 0,
          ops: [
            ...layout.objects.map((object) => ({ type: "add" as const, object })),
            // With the objects, so the scene never has one without the other.
            ...(marks ? [{ type: "set scene setting" as const, key: ASSUMED_SIZES_KEY, value: marks }] : []),
          ],
        },
        "breakdown-confirm",
        "drawn",
      );
      if (!result.ok) {
        const error = (await result.json()) as {
          error: string;
          details: unknown;
        };
        throw new ApiError(
          result.status === 422 ? 422 : 503,
          error.error,
          error.details,
        );
      }
      await c.env.DB.prepare(
        "UPDATE breakdowns SET status='confirmed',scene_id=?,updated_at=? WHERE id=? AND user_id=?",
      )
        .bind(scene.id, new Date().toISOString(), current.id, userId)
        .run();
    } catch (error) {
      if (sceneId)
        await sceneRequest(c.env, userId, sceneId, "/delete", "DELETE");
      await c.env.DB.prepare(
        "UPDATE breakdowns SET status='draft', scene_id=NULL WHERE id=? AND user_id=?",
      )
        .bind(current.id, userId)
        .run();
      throw error;
    }
    // After the block above, which deletes the scene on an error: a take that
    // cannot be saved must not cost the scene. Making it current adds a
    // revision, so the scene is read again.
    await ensureFirstTake(c.env, userId, sceneId);
    return sceneRequest(c.env, userId, sceneId, "/snapshot");
  });
  return routes;
}
export default createBreakdownRoutes();
