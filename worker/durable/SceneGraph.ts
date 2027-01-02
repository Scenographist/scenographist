import { isOwnerSceneMedia } from "../lib/scene-media-access";
import { z } from "zod";
import type { Env } from "../env";
import { toScene, type SceneRow } from "../db/rows";
import {
  applyOps,
  batchSchema,
  bytes,
  MAX_SCENE_BYTES,
  MAX_SCENE_OBJECTS,
  MAX_SCENE_LOG,
  MAX_SCENE_LOG_BYTES,
  sceneSchema,
  sceneReplacementSchema,
  operationSchema,
  replacementOps,
  sceneAssetKeys,
  SceneValidationError,
  validateScene,
  type Scene,
  type SceneLog,
  type SceneOp,
  type SceneOrigin,
} from "../../shared/scene";
import { assertMountsCarried } from "../../shared/lens/stage/mounting";
import { ApiError } from "../lib/errors";
import {
  workspacePreviewInput, workspaceApproval, workspacePlan, WORKSPACE_ADAPTER, WORKSPACE_VALIDATOR,
  type WorkspaceAction,
} from "../../shared/workspace-edit";
import { workspaceHelp, type TriedValue } from "../../shared/workspace-repairs";
import { canonicalJson, sha256Hex } from "../../shared/export/take-publication";
import { CAD_KIND, cadApplySchema, type CadApplyReceipt } from "../../shared/native-cad/saved";
import { prepareCadApply } from "../services/cad-design";
import { repairProvenance } from "../services/scene";
import { deriveStage, handoffSucceeded } from "../services/stage";
import { assertRunning, readSwitches } from "../services/switches";
import { SOURCE_ELEMENT_KIND, SPECKLE_SCENE_SOURCE, SPECKLE_SETTING_KEY } from "../../shared/speckle-mapping";
import { noteSceneEdited } from "../services/withdrawals";
import { liveScene } from "../db/deleted";

interface Identity {
  sceneId: string;
  userId: string;
  role: string;
  /** Owner sockets: the stored id of the session that opened it. The socket ends with it. */
  sessionId?: string;
  /** Reviewer sockets (#19): the review link, the typed name and a socket id. */
  linkId?: string;
  /** Persisted with the socket so lease enforcement survives hibernation. */
  reviewExpiresAt?: number | null;
  name?: string;
  sid?: string;
  camera?: unknown;
}
/**
 * Reviewers on one link share the scene object with its editors. Bound them per
 * link so one shared URL cannot use up the scene's socket budget.
 */
export const MAX_REVIEWERS_PER_LINK = 12;
/** Write sources that may set a world's providerGroundOffset (#162). */
const PROVIDER_GROUND_SOURCES = new Set(["worlds", "takes"]);
/**
 * Only the Speckle import adds imported elements, says where one came from, or
 * records which version a scene holds (#1124). They can still be unlocked,
 * moved or deleted like anything else; the next import puts them back.
 */
function assertImportsKept(before: Scene, after: Scene) {
  const origin = new Map(before.objects.filter((o) => o.kind === SOURCE_ELEMENT_KIND).map((o) => [o.id, canonicalJson(o.params)]));
  if (after.objects.some((o) => o.kind === SOURCE_ELEMENT_KIND ? origin.get(o.id) !== canonicalJson(o.params) : origin.has(o.id)))
    throw new ApiError(422, "Only an import can add an imported element or change where it came from. To bring one back, import its version again.");
  if (canonicalJson(after.settings[SPECKLE_SETTING_KEY] ?? null) !== canonicalJson(before.settings[SPECKLE_SETTING_KEY] ?? null))
    throw new ApiError(422, "Only an import can change which model version this scene holds.");
}
const presenceSchema = z
  .object({
    type: z.literal("presence"),
    name: z.string().trim().min(1).max(80).optional(),
    camera: z
      .object({
        position: z.object({ x: z.number().finite(), y: z.number().finite(), z: z.number().finite() }).strict(),
        target: z.object({ x: z.number().finite(), y: z.number().finite(), z: z.number().finite() }).strict(),
      })
      .strict()
      .optional(),
  })
  .strict();
interface WorkspaceReceipt {
  id: string;
  digest: string;
  snapshot: string;
  revision: number;
  expires: number;
  action: WorkspaceAction;
  /** One operation in receipts saved before a height change also moved the object. */
  inverse: SceneOp | SceneOp[];
  patch: SceneOp | SceneOp[];
}

const WORKSPACE_PREVIEWS = "workspace-edit-previews/v1";
const REGISTERED = "edited-scene-registered";
/** Digests of the alternatives this coordinator computed and offered, newest last. */
const WORKSPACE_OFFERS = "workspace-edit-offers/v1";
const APPROVAL_TTL = 5 * 60_000;
const PREVIEW_RETENTION = 24 * 60 * 60_000;

export class SceneGraph implements DurableObject {
  constructor(
    private state: DurableObjectState,
    private env: Env,
  ) {}
  async fetch(request: Request): Promise<Response> {
    return this.state.blockConcurrencyWhile(async () => {
      try {
        return await this.handle(request);
      } catch (e) {
        return this.error(e);
      }
    });
  }
  private error(e: unknown) {
    if (e instanceof SceneValidationError)
      return Response.json(
        { error: e.message, details: e.violations },
        { status: 422 },
      );
    if (e instanceof SyntaxError)
      return Response.json({ error: "Invalid JSON operation batch" }, { status: 400 });
    if (e instanceof ApiError)
      return Response.json(
        { error: e.message, details: e.details },
        { status: e.status },
      );
    if (e instanceof Error && e.name === "ZodError")
      return Response.json(
        { error: "Invalid scene operation", details: JSON.parse(e.message) },
        { status: 400 },
      );
    console.error("Scene write failed", e);
    return Response.json({ error: "Scene write failed" }, { status: 500 });
  }
  /** `deleted` is for the final deletion alone, which acts on a scene nothing else can read. */
  private async load(identity: Identity, deleted = false) {
    const row = await this.env.DB.prepare(
      `SELECT * FROM scenes WHERE id=? AND user_id=?${deleted ? "" : ` AND ${liveScene("scenes.id")}`}`,
    )
      .bind(identity.sceneId, identity.userId)
      .first<SceneRow>();
    if (!row) throw new ApiError(404, "Scene not found");
    return toScene(row);
  }
  private async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    // Internal (#548): asked while restoring, when D1 may not have the scene. No route leads here.
    if (url.pathname === "/issued-revision") return Response.json({ revision: this.issuedRevision(), registered: await this.registered() });
    // Internal (#548): a restore reopens this scene at a number above all others. Never lowers it. No route leads here.
    if (url.pathname === "/raise-issued-revision" && request.method === "POST") {
      const { revision } = (await request.json()) as { revision: unknown };
      if (!Number.isSafeInteger(revision) || (revision as number) < 0) return new Response(null, { status: 400 });
      this.noteIssued(revision as number);
      return Response.json({ revision: this.issuedRevision() });
    }
    const identity = {
      sceneId: request.headers.get("X-Scene-Id")!,
      userId: request.headers.get("X-User-Id")!,
      role: request.headers.get("X-Scene-Role") ?? "owner",
    } as Identity;
    if (identity.role === "reviewer") {
      identity.linkId = request.headers.get("X-Review-Link") ?? undefined;
      if (url.pathname === "/live") {
        const deadline = request.headers.get("X-Review-Expires-At");
        if (deadline === null) throw new ApiError(401, "Review link authentication required");
        identity.reviewExpiresAt = deadline === "" ? null : Number(deadline);
        if (identity.reviewExpiresAt !== null && (!Number.isSafeInteger(identity.reviewExpiresAt) || identity.reviewExpiresAt <= Date.now()))
          throw new ApiError(410, "Review access has expired");
      }
      identity.name = (request.headers.get("X-Reviewer-Name") ?? "").slice(0, 80) || "Reviewer";
    }
    this.expireReviewers();
    // Internal: the scene is in Recently deleted, so nobody stays connected to it.
    if (url.pathname === "/hidden" && request.method === "POST") {
      for (const ws of this.state.getWebSockets()) {
        const reviewer = (ws.deserializeAttachment() as Identity | null)?.role === "reviewer";
        ws.close(reviewer ? 4403 : 1000, reviewer ? "Review link not found" : "Scene deleted");
      }
      await this.scheduleReviewExpiry();
      return new Response(null, { status: 204 });
    }
    const scene = await this.load(identity, request.method === "DELETE");
    if (url.pathname === "/live") {
      if (identity.role === "reviewer" && this.reviewExpired(identity))
        throw new ApiError(410, "Review access has expired");
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket")
        return new Response(null, { status: 426 });
      if (this.state.getWebSockets().filter(ws => ws.readyState === WebSocket.OPEN).length >= 100)
        throw new ApiError(503, "Scene connection limit reached");
      if (
        identity.role === "reviewer" &&
        this.reviewers(identity.linkId).length >= MAX_REVIEWERS_PER_LINK
      )
        throw new ApiError(
          503,
          `This review link already has ${MAX_REVIEWERS_PER_LINK} reviewers connected; try again when someone leaves`,
        );
      const pair = new WebSocketPair();
      this.state.acceptWebSocket(pair[1]);
      if (identity.role === "reviewer") {
        identity.sid = crypto.randomUUID();
        pair[1].serializeAttachment(identity);
        try { await this.scheduleReviewExpiry(); }
        catch (error) { pair[1].close(1011, "Reconnect"); throw error; }
        // Closing a revoked link's sockets could not reach this one before it was accepted.
        const revoked = await this.env.DB.prepare("SELECT 1 FROM review_links WHERE id = ? AND revoked_at IS NULL").bind(identity.linkId ?? null).first()
          .then((open) => !open, () => { pair[1].close(1011, "Reconnect"); throw new ApiError(503, "Review access could not be checked"); });
        if (revoked) {
          pair[1].close(4403, "Review link revoked");
          return new Response(null, { status: 101, webSocket: pair[0] });
        }
        if (this.reviewExpired(identity)) {
          this.refuseReviewer(pair[1], identity);
          return new Response(null, { status: 101, webSocket: pair[0] });
        }
        pair[1].send(
          JSON.stringify({
            type: "presence-state",
            self: identity.sid,
            peers: this.reviewers(identity.linkId)
              .map((ws) => ws.deserializeAttachment() as Identity)
              .filter((p) => p.sid !== identity.sid)
              .map((p) => ({ sid: p.sid, name: p.name, camera: p.camera ?? null })),
          }),
        );
        this.toLink(identity.linkId, { type: "presence", sid: identity.sid, name: identity.name, camera: null }, pair[1]);
        await this.tellPresence();
      } else {
        identity.sessionId = request.headers.get("X-Session-Id") ?? undefined;
        if (!identity.sessionId) throw new ApiError(401, "Sign in to open this scene");
        pair[1].serializeAttachment(identity);
        const present = this.present();
        if (present.length) pair[1].send(JSON.stringify({ type: "review-presence", reviewers: present }));
      }
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    // Internal (#19): comment rows and decisions go to reviewers on that link.
    if (url.pathname === "/review-broadcast" && request.method === "POST") {
      const { linkId, event } = (await request.json()) as { linkId: string; event: { type?: string } };
      this.toLink(linkId, event);
      // The owner's Studio reads its own review list again (#1094).
      await this.tellOwners({ type: "review", change: event.type });
      return new Response(null, { status: 204 });
    }
    // Internal (#19): a revoked link's sockets are closed at once.
    if (url.pathname === "/review-close" && request.method === "POST") {
      const { linkId } = (await request.json()) as { linkId: string };
      for (const ws of this.reviewers(linkId)) ws.close(4403, "Review link revoked");
      await this.scheduleReviewExpiry();
      return new Response(null, { status: 204 });
    }
    if (request.method === "DELETE") {
      // A scene last edited before this record existed gets its number here.
      this.noteIssued(scene.revision);
      // The creation receipt outlives its scene so a replay cannot revive it;
      // the brief it kept (#362) goes with the scene, or neither goes: a retry
      // after the scene is gone could no longer reach the brief.
      await this.env.DB.batch([
        this.env.DB.prepare("DELETE FROM scenes WHERE id=? AND user_id=?").bind(identity.sceneId, identity.userId),
        this.env.DB.prepare("UPDATE scene_creations SET request=json_remove(request,'$.brief') WHERE user_id=? AND scene_id=? AND json_type(request,'$.brief') IS NOT NULL")
          .bind(identity.userId, identity.sceneId),
      ]);
      for (const ws of this.state.getWebSockets())
        ws.close(1000, "Scene deleted");
      await this.state.storage.deleteAlarm();
      // Everything but the highest revision, which a restore still needs (#548).
      const { kv } = this.state.storage;
      for (const key of [...kv.list()].map(([key]) => key)) kv.delete(key);
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/snapshot") return Response.json(scene);
    if (url.pathname === "/title" && request.method === "PUT") {
      // Here, not in the route: an edit being saved writes the title it loaded.
      // The document does not change, so its revision stays and open editors
      // keep their unsaved edits.
      const { title } = (await request.json()) as { title: string };
      await this.env.DB.prepare("UPDATE scenes SET title=?,updated_at=? WHERE id=? AND user_id=?")
        .bind(title, new Date().toISOString(), scene.id, identity.userId)
        .run();
      // Reviewers see the name frozen in their take.
      for (const ws of this.state.getWebSockets())
        if ((ws.deserializeAttachment() as Identity | null)?.role === "owner")
          try { ws.send(JSON.stringify({ type: "title" })); } catch { /* A closing tab reads it when it opens again. */ }
      return Response.json({ ...scene, title });
    }
    if (identity.role === "owner" && request.method === "POST" && url.pathname.startsWith("/workspace-edit/"))
      return this.workspaceEdit(identity, scene, url.pathname.split("/").at(-1), await request.json());

    if (url.pathname === "/notify" && request.method === "POST") {
      // Job progress (#9) and proposals (#1094) for open editors; no revision, nothing stored.
      await this.tellOwners(await request.json());
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/log") {
      const since = Number(url.searchParams.get("since") ?? 0),
        objectId = url.searchParams.get("objectId");
      if (!Number.isSafeInteger(since) || since < 0)
        throw new ApiError(400, "Invalid revision");
      const { results } = await this.env.DB.prepare(
        "SELECT entry FROM scene_operations WHERE scene_id=? AND revision>? ORDER BY revision",
      )
        .bind(scene.id, since)
        .all<{ entry: string }>();
      const log = results.map((r) => JSON.parse(r.entry) as SceneLog);
      return Response.json(
        log.filter(
          (e) =>
            !objectId ||
            e.ops.some((op) =>
              op.type === "add"
                ? op.object.id === objectId
                : ("id" in op && op.id === objectId) ||
                  (op.type === "set material" && op.partId === objectId),
            ),
        ),
      );
    }
    if (url.pathname === "/replace" && request.method === "PUT") {
      const input=sceneReplacementSchema.parse(await request.json());
      const {objects,baseRevision,...metadata}=input;
      const ops = replacementOps(scene.objects, objects);
      // Even an unchanged replacement records a revision, so callers can rely on it.
      const source = request.headers.get("X-Scene-Source");
      return this.commit(identity,scene,{baseRevision,ops},"drawn",!source || source === "client" ? "replace" : source,metadata);
    }
    if (request.method === "POST" && url.pathname === "/cad-apply") {
      if (identity.role !== "owner") throw new ApiError(403, "CAD Apply requires the scene owner");
      const input = cadApplySchema.parse(await request.json());
      const prepared = await prepareCadApply(this.env, scene, identity.userId, input);
      if ("replay" in prepared) return Response.json(prepared.replay);
      await this.commit(identity, scene, { baseRevision: input.baseRevision, ops: prepared.ops },
        "drawn", "cad-apply", undefined, undefined, prepared);
      return Response.json(prepared.receipt);
    }
    if (request.method === "POST" && url.pathname === "/ops") {
      if (
        Number(request.headers.get("Content-Length") ?? 0) >
        MAX_SCENE_BYTES * 2
      )
        throw new ApiError(413, "Operation batch too large");
      const body = await request.text();
      if (new TextEncoder().encode(body).length > MAX_SCENE_BYTES * 2)
        throw new ApiError(413, "Operation batch too large");
      return this.commit(
        identity,
        scene,
        JSON.parse(body),
        (request.headers.get("X-Scene-Origin") as SceneOrigin) ?? "drawn",
        request.headers.get("X-Scene-Source") ?? "client",
        undefined,
        undefined,
        undefined,
        request.headers.get("X-Scene-Command") ?? undefined,
      );
    }
    return new Response(null, { status: 404 });
  }
  private async workspaceEdit(identity: Identity, scene: Scene, path: string | undefined, raw: unknown) {
    const records = (await this.state.storage.get<WorkspaceReceipt[]>(WORKSPACE_PREVIEWS) ?? [])
      .filter(record => record.expires + PREVIEW_RETENTION > Date.now());
    if (path === "preview") {
      const input = workspacePreviewInput.parse(raw), { baseRevision } = input;
      if (baseRevision !== scene.revision) throw new ApiError(409, "Scene changed. Recheck the draft against the current revision.");
      const offers = await this.state.storage.get<string[]>(WORKSPACE_OFFERS) ?? [];
      const offerDigest = (offered: WorkspaceAction) => sha256Hex(canonicalJson({ revision: scene.revision, action: offered }));
      // Only a value computed here, for this revision, is recorded as computed.
      const action = input.action.quantity.evidence === "checked-alternative" && !offers.includes(await offerDigest(input.action))
        ? { ...input.action, quantity: { ...input.action.quantity, evidence: "designer-supplied" as const } } : input.action;
      const plan = workspacePlan(scene, action);
      if (plan.state !== "ready") {
        const tried: TriedValue[] = [], help = workspaceHelp(scene, action, tried);
        if (help?.state === "alternatives") {
          const made = await Promise.all(help.alternatives.map(a => offerDigest(a.action)));
          await this.state.storage.put(WORKSPACE_OFFERS, [...offers.filter(d => !made.includes(d)), ...made].slice(-32));
        }
        return Response.json({ ...plan, revision: scene.revision, quotedCredits: 0, help, tried });
      }
      const id = crypto.randomUUID();
      const expires = Date.now() + APPROVAL_TTL;
      const snapshot = await sha256Hex(canonicalJson(scene));
      const digest = await sha256Hex(canonicalJson({
        id, sceneId: scene.id, projectId: scene.projectId, revision: scene.revision, snapshot,
        action, ops: plan.ops, expires, quotedCredits: 0, adapter: WORKSPACE_ADAPTER, validator: WORKSPACE_VALIDATOR,
      }));
      const receipt = { id, digest, snapshot, revision: scene.revision, expires, action, inverse: plan.inverse, patch: plan.ops };
      await this.state.storage.put(WORKSPACE_PREVIEWS, [...records.slice(-31), receipt]);
      const { inverse: _inverse, ...preview } = plan;
      return Response.json({ ...preview, id, digest, revision: scene.revision, expires, quotedCredits: 0,
        adapter: WORKSPACE_ADAPTER, validator: WORKSPACE_VALIDATOR, evidence: action.quantity });
    }
    const approval = workspaceApproval.parse(raw);
    const record = records.find(record => record.id === approval.id && record.digest === approval.digest);
    if (!record) throw new ApiError(404, "Edit preview not found");
    const appliedRevision = record.revision + 1;
    const appliedSource = `workspace-edit:${record.id}`;
    const undoSource = `workspace-undo:${record.id}`;
    const sourceAt = async (revision: number) => {
      const row = await this.env.DB.prepare("SELECT entry FROM scene_operations WHERE scene_id=? AND revision=?")
        .bind(scene.id, revision).first<{ entry: string }>();
      return row ? (JSON.parse(row.entry) as SceneLog).source : null;
    };
    const applied = scene.revision >= appliedRevision && await sourceAt(appliedRevision) === appliedSource;
    if (path === "cancel") {
      if (applied) throw new ApiError(409, "This edit already applied. Use Undo.");
      await this.state.storage.put(WORKSPACE_PREVIEWS, records.filter(item => item.id !== record.id));
      return new Response(null, { status: 204 });
    }
    if (path === "undo") {
      if (!applied) throw new ApiError(409, "The original edit is not in the retained scene history");
      if (scene.revision >= appliedRevision + 1 && await sourceAt(appliedRevision + 1) === undoSource)
        return Response.json({ scene, revision: appliedRevision + 1, replayed: true });
      if (scene.revision !== appliedRevision) throw new ApiError(409, "A later edit is present. Keep it and use the inspector to compensate.");
      return this.commitWorkspace(identity, scene, [record.inverse].flat(), undoSource, record, "undo");
    }
    if (path !== "apply") return new Response(null, { status: 404 });
    if (applied) return Response.json({ scene, revision: appliedRevision, replayed: true });
    if (record.expires <= Date.now()) throw new ApiError(409, "Approval expired. Preview the edit again.");
    if (scene.revision !== record.revision || await sha256Hex(canonicalJson(scene)) !== record.snapshot)
      throw new ApiError(409, "Scene changed. Recheck the draft against the current revision.");
    const plan = workspacePlan(scene, record.action);
    if (plan.state !== "ready") throw new ApiError(422, "The edit no longer passes validation", plan);
    if (canonicalJson(plan.ops) !== canonicalJson([record.patch].flat()))
      throw new ApiError(409, "Preview changed. Recheck before applying.");
    return this.commitWorkspace(identity, scene, plan.ops, appliedSource, record, "apply");
  }
  private async commitWorkspace(
    identity: Identity, scene: Scene, ops: SceneOp[], source: string,
    record: WorkspaceReceipt, phase: "apply" | "undo",
  ) {
    const evidence = { approvalId: record.id, digest: record.digest, action: record.action,
      adapter: WORKSPACE_ADAPTER, validator: WORKSPACE_VALIDATOR, phase };
    const response = await this.commit(identity, scene, { baseRevision: scene.revision, ops }, "drawn", source, undefined, evidence);
    return Response.json({ scene: await response.json(), revision: scene.revision + 1, replayed: false });
  }
  /**
   * The highest revision this scene may ever have used (#548), kept where a D1
   * restore cannot lower it. Saved before the commit: the runtime sends nothing to
   * D1 until it is stored, and a failure stops the edit. If the commit then fails,
   * the number is one too high, which is safe. See docs/project-restore-rehearsal.md.
   */
  private noteIssued(revision: number) {
    const { sql } = this.state.storage;
    // A table, not key-value storage, so that a database export is readable.
    sql.exec("CREATE TABLE IF NOT EXISTS issued_revision (id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL)");
    sql.exec(`INSERT INTO issued_revision VALUES (1, ?)
      ON CONFLICT(id) DO UPDATE SET revision = excluded.revision WHERE excluded.revision > revision`, revision);
  }
  private issuedRevision(): number | null {
    const { sql } = this.state.storage;
    if (!sql.exec("SELECT 1 FROM sqlite_master WHERE name = 'issued_revision'").toArray().length) return null;
    return sql.exec<{ revision: number }>("SELECT revision FROM issued_revision").toArray()[0]?.revision ?? null;
  }
  /** Whether this scene is in the account's list of edited scenes (#548). Remembered here so it is asked once. */
  private async registered(): Promise<boolean> {
    return (await this.state.storage.get(REGISTERED)) === true;
  }
  /** The list first, the memory second, the number last: an interruption leaves too much evidence, never too little. */
  private async register(identity: Identity) {
    if (!(await this.registered()) && await noteSceneEdited(this.env, identity.userId, identity.sceneId))
      await this.state.storage.put(REGISTERED, true);
  }
  private async commit(
    identity: Identity,
    scene: Scene,
    raw: unknown,
    origin: SceneOrigin,
    source: string,
    metadata?: Partial<Pick<Scene,"title"|"discipline"|"bounds"|"settings">>,
    workspaceEvidence?: SceneLog["workspaceEvidence"],
    cad?: { receipt: CadApplyReceipt; requestDigest: string },
    commandId?: string,
  ): Promise<Response> {
    // A bounded snapshot can change every mutable field of all 500 objects.
    // Keep ordinary client batches capped separately; replacements are also
    // constrained by scene count/byte limits and committed atomically.
    const schema=metadata ? batchSchema.extend({ops:z.array(operationSchema).max(MAX_SCENE_OBJECTS * 16)}) : batchSchema;
    const batch = schema.parse(raw);
    if (batch.baseRevision !== scene.revision)
      throw new ApiError(409, "Scene revision changed; reload and retry", {
        revision: scene.revision,
      });
    if (!cad && !(source === "takes" && metadata)) {
      const cadIds = new Set(scene.objects.filter(object => object.kind === CAD_KIND).map(object => object.id));
      for (const op of batch.ops) {
        if ((op.type === "add" && op.object.kind === CAD_KIND) ||
          ("id" in op && cadIds.has(op.id) && (op.type === "resize" || op.type === "set params" || op.type === "set asset"))) {
          throw new ApiError(409, "Use CAD Apply to edit an authored CAD recipe or its geometry");
        }
      }
    }
    let next: Scene;
    try {
      // Snapshot replacements restore their palette and references together.
      // Validating new references against the live palette rejects legitimate
      // take restores; no intermediate state is persisted or broadcast.
      next = applyOps(metadata?.settings ? { ...scene, settings: metadata.settings } : scene, batch.ops);
      // A take or a replacement brings back a whole document as it was saved.
      if (!metadata) assertMountsCarried(scene, next, batch.ops);
    } catch (e) {
      if (e instanceof SceneValidationError) throw e;
      throw new ApiError(
        400,
        e instanceof Error ? e.message : "Invalid operation",
      );
    }
    const provenance: SceneLog["provenance"] = {};
    for (const op of batch.ops) {
      const id = op.type === "add" ? op.object.id : "id" in op ? op.id : null;
      const target = next.objects.find((o) => o.id === id);
      if (!target) continue;
      if (op.type === "add")
        target.provenance = origin === "drawn" ? "exact" : "visual only";
      if (origin !== "drawn" && ["add","move","resize","rotate","set params","set asset"].includes(op.type)) target.provenance = "visual only";
      if (target.asset) {
        if (!isOwnerSceneMedia(identity.userId, target.asset, scene.projectId))
          throw new ApiError(400, "Asset must belong to the scene owner");
        // An uploaded/external mesh has no verified dimensional provenance.
        // A measured envelope does not certify the mesh placed inside it.
        target.provenance = "visual only";
      }
      if (target.kind === "world") {
        // A world is never metre-true, whoever wrote it (#12).
        target.provenance = "visual only";
        const params = target.params as Record<string, unknown>;
        for (const field of ["splatKey", "colliderKey", "meshKey"]) {
          const key = params[field];
          if (typeof key === "string" && !isOwnerSceneMedia(identity.userId, key, scene.projectId))
            throw new ApiError(400, "World files must belong to the scene owner");
        }
        // The provider's ground offset is the generation pipeline's to write
        // (#162). Only the pipeline ("worlds") and a take restore ("takes")
        // may set it. Every other write (a params edit, remove + add in one
        // batch, a scene replacement, a command) keeps the stored value of a
        // world that already exists, and a new world gets none, so "Align
        // ground" only ever restores a value the World API supplied.
        if (!PROVIDER_GROUND_SOURCES.has(source)) {
          const before = scene.objects.find((o) => o.id === target.id);
          const stored = before?.kind === "world" ? (before.params as Record<string, unknown>).providerGroundOffset : undefined;
          if (stored === undefined) delete params.providerGroundOffset;
          else params.providerGroundOffset = stored;
        }
      }
      // Editing a generated mesh's size never silently certifies its geometry.
      provenance[target.id] = target.provenance;
    }
    // Repair older labels on the next committed revision, untouched objects included.
    for (const id of repairProvenance(next.objects)) provenance[id] = "visual only";
    if (metadata) Object.assign(next,metadata);
    // A take restore brings back what this scene itself held.
    if (source !== SPECKLE_SCENE_SOURCE && !(source === "takes" && metadata)) assertImportsKept(scene, next);
    // Lens settings may hold R2 keys (shot thumbnails, LOD files).
    for (const key of sceneAssetKeys(next))
      if (!isOwnerSceneMedia(identity.userId, key, scene.projectId))
        throw new ApiError(400, "Asset must belong to the scene owner");
    next.revision = scene.revision + 1;
    const violations = validateScene(next);
    if (violations.length) throw new SceneValidationError(violations);
    sceneSchema.parse(next);
    // #13: the stage is derived here, in the one validated write path.
    const stage = deriveStage(next, {
      handedOff: await handoffSucceeded(this.env.DB, scene.id),
    });
    const time = new Date().toISOString(),
      entry: SceneLog = {
        revision: next.revision,
        userId: identity.userId,
        source,
        ops: batch.ops,
        time,
        ...(metadata ? {snapshotRequired:true} : {}),
        ...(commandId ? { commandId } : {}),
        ...(workspaceEvidence ? { workspaceEvidence } : {}),
        provenance,
      };
    // Work out retention before committing. Trimming after the transaction
    // could report a failed request after its edit was already persisted, or
    // leave an over-budget history when D1 failed during that second write.
    const encodedEntry = JSON.stringify(entry);
    const log = await this.env.DB.prepare(
      "SELECT revision,entry FROM scene_operations WHERE scene_id=? ORDER BY revision DESC",
    )
      .bind(scene.id)
      .all<{ revision: number; entry: string }>();
    let total = bytes(entry);
    let cutoff = next.revision - MAX_SCENE_LOG;
    for (const row of log.results) {
      total += new TextEncoder().encode(row.entry).length;
      if (total > MAX_SCENE_LOG_BYTES) {
        cutoff = Math.max(cutoff, row.revision);
        break;
      }
    }
    await this.register(identity);
    this.noteIssued(next.revision);
    // D1 is the recovery source. Snapshot, accepted batch and both retention
    // limits share one transaction. Only then acknowledge or broadcast.
    const result = await this.env.DB.batch([
      this.env.DB.prepare(
        "UPDATE scenes SET graph=?,bounds=?,revision=?,updated_at=?,title=?,discipline=?,stage=? WHERE id=? AND user_id=? AND revision=?",
      ).bind(
        JSON.stringify(next),
        JSON.stringify(next.bounds),
        next.revision,
        time,
        next.title,
        next.discipline,
        stage,
        scene.id,
        identity.userId,
        scene.revision,
      ),
      ...(cad ? [this.env.DB.prepare(
        `INSERT INTO cad_operations (scene_id, operation_id, object_id, scene_revision, request_digest, receipt)
         SELECT ?, ?, ?, ?, ?, ? WHERE changes() = 1`,
      ).bind(scene.id, cad.receipt.operationId, cad.receipt.objectId, next.revision,
        cad.requestDigest, JSON.stringify(cad.receipt))] : []),
      this.env.DB.prepare(
        "INSERT INTO scene_operations(scene_id,revision,entry) VALUES (?,?,?)",
      ).bind(scene.id, next.revision, encodedEntry),
      this.env.DB.prepare(
        "DELETE FROM scene_operations WHERE scene_id=? AND revision<=?",
      ).bind(scene.id, cutoff),
    ]);
    if (!result[0].meta.changes)
      throw new ApiError(409, "Scene revision changed");
    // Cache failure cannot roll back a successful D1 commit. Reads recover from D1.
    try {
      await this.state.storage.put("scene", next);
    } catch (e) {
      console.error("Scene cache write failed", e);
    }
    const event = JSON.stringify(entry);
    await this.closeEndedSessions();
    // Reviewers look at a frozen take, not the live document.
    for (const ws of this.state.getWebSockets()) {
      if ((ws.deserializeAttachment() as Identity | null)?.role === "reviewer") continue;
      try {
        ws.send(event);
      } catch {
        ws.close(1011, "Reconnect");
      }
    }
    return Response.json(next);
  }
  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    await this.state.blockConcurrencyWhile(async () => {
      const identity = ws.deserializeAttachment() as Identity;
      if (identity.role === "reviewer") {
        await this.reviewerMessage(ws, identity, message);
        return;
      }
      if (identity.role !== "owner") return;
      await this.closeEndedSessions();
      if (ws.readyState !== WebSocket.OPEN) return;
      try {
        if (
          typeof message !== "string" ||
          new TextEncoder().encode(message).length > MAX_SCENE_BYTES * 2
        )
          throw new ApiError(413, "Operation batch too large");
        // A socket opened before a pause does not pass the request gate again (#1329).
        assertRunning(await readSwitches(this.env), "changes");
        const response = await this.commit(
          identity,
          await this.load(identity),
          JSON.parse(message),
          "drawn",
          "socket",
        );
        if (!response.ok)
          ws.send(JSON.stringify({ error: await response.json() }));
      } catch (e) {
        const response = this.error(e);
        ws.send(
          JSON.stringify({
            error: await response.json(),
            status: response.status,
          }),
        );
      }
    });
  }
  private reviewExpired(identity: Identity, now = Date.now()) {
    // Old sockets lack a lease; require reconnect through the HTTP auth gate.
    return identity.reviewExpiresAt === undefined ||
      (identity.reviewExpiresAt !== null && identity.reviewExpiresAt <= now);
  }
  private refuseReviewer(ws: WebSocket, identity: Identity) {
    ws.close(4403, identity.reviewExpiresAt === undefined
      ? "Review access needs authentication; reopen the link"
      : "Review access has expired");
  }
  /**
   * Signing out, a password reset or an operator ends a session in D1 only, so
   * an open editor is checked before it may write or is told anything. If the
   * check itself fails the editors are closed too; they reconnect and sign in.
   */
  private async closeEndedSessions() {
    const editors = this.state.getWebSockets().flatMap((ws) => {
      const identity = ws.deserializeAttachment() as Identity | null;
      return ws.readyState === WebSocket.OPEN && identity?.role === "owner" ? [{ ws, identity }] : [];
    });
    if (!editors.length) return;
    try {
      const { results } = await this.env.DB.prepare(
        "SELECT id, user_id FROM sessions WHERE expires_at > ? AND id IN (SELECT value FROM json_each(?))",
      ).bind(Math.floor(Date.now() / 1000), JSON.stringify([...new Set(editors.map((e) => e.identity.sessionId ?? ""))]))
        .all<{ id: string; user_id: string }>();
      for (const { ws, identity } of editors)
        if (!results.some((s) => s.id === identity.sessionId && s.user_id === identity.userId)) ws.close(4401, "Signed out");
    } catch (e) {
      console.error("Editor sessions could not be checked", e);
      for (const { ws } of editors) ws.close(1011, "Reconnect");
    }
  }
  private expireReviewers() {
    for (const ws of this.state.getWebSockets()) {
      const identity = ws.deserializeAttachment() as Identity | null;
      if (ws.readyState === WebSocket.OPEN && identity?.role === "reviewer" && this.reviewExpired(identity))
        this.refuseReviewer(ws, identity);
    }
  }
  private async scheduleReviewExpiry() {
    let next: number | null = null;
    const now = Date.now();
    for (const ws of this.state.getWebSockets()) {
      const identity = ws.deserializeAttachment() as Identity | null;
      if (ws.readyState === WebSocket.OPEN && identity?.role === "reviewer" &&
          typeof identity.reviewExpiresAt === "number" && identity.reviewExpiresAt > now)
        next = next === null ? identity.reviewExpiresAt : Math.min(next, identity.reviewExpiresAt);
    }
    const current = await this.state.storage.getAlarm();
    if (next === null) { if (current !== null) await this.state.storage.deleteAlarm(); }
    else if (current !== next) await this.state.storage.setAlarm(next);
  }
  async alarm() {
    this.expireReviewers();
    await this.scheduleReviewExpiry();
  }
  private reviewers(linkId: string | undefined) {
    return this.state.getWebSockets().filter((ws) => {
      const a = ws.deserializeAttachment() as Identity | null;
      return ws.readyState === WebSocket.OPEN && a?.role === "reviewer" && a.linkId === linkId;
    });
  }
  private toLink(linkId: string | undefined, event: unknown, except?: WebSocket) {
    const data = JSON.stringify(event);
    for (const ws of this.reviewers(linkId)) {
      if (ws === except) continue;
      const identity = ws.deserializeAttachment() as Identity;
      if (this.reviewExpired(identity)) {
        this.refuseReviewer(ws, identity);
        continue;
      }
      try {
        ws.send(data);
      } catch {
        /* closed socket; its close handler announces the leave */
      }
    }
  }
  /** For the owner's open editors alone: reviewers are never told. */
  private async tellOwners(event: unknown) {
    await this.closeEndedSessions();
    const data = JSON.stringify(event);
    for (const ws of this.state.getWebSockets()) {
      if (ws.readyState !== WebSocket.OPEN || (ws.deserializeAttachment() as Identity | null)?.role !== "owner") continue;
      try { ws.send(data); } catch { ws.close(1011, "Reconnect"); }
    }
  }
  /** Who has a review page open, on any link (#1094). */
  private present(leaving?: WebSocket) {
    return this.state.getWebSockets().flatMap((ws) => {
      const a = ws.deserializeAttachment() as Identity | null;
      return ws !== leaving && ws.readyState === WebSocket.OPEN && a?.role === "reviewer" ? [{ sid: a.sid, linkId: a.linkId, name: a.name ?? "" }] : [];
    }).sort((a, b) => a.name.localeCompare(b.name));
  }
  private tellPresence(leaving?: WebSocket) {
    return this.tellOwners({ type: "review-presence", reviewers: this.present(leaving) });
  }
  private async reviewerMessage(ws: WebSocket, identity: Identity, message: string | ArrayBuffer) {
    if (this.reviewExpired(identity)) {
      this.expireReviewers();
      return;
    }
    let parsed: unknown = null;
    try {
      if (typeof message === "string" && message.length <= 4096) parsed = JSON.parse(message);
    } catch {
      /* fall through to refusal */
    }
    const presence = presenceSchema.safeParse(parsed);
    if (!presence.success) {
      // Scene operations (or anything else) from a reviewer change nothing.
      ws.send(
        JSON.stringify({
          error: { error: "Reviewers cannot change the scene" },
          status: 403,
        }),
      );
      return;
    }
    const renamed = !!presence.data.name && presence.data.name !== identity.name;
    if (presence.data.name) identity.name = presence.data.name;
    if (presence.data.camera) identity.camera = presence.data.camera;
    ws.serializeAttachment(identity);
    this.toLink(
      identity.linkId,
      { type: "presence", sid: identity.sid, name: identity.name, camera: identity.camera ?? null },
      ws,
    );
    if (renamed) await this.tellPresence();
  }
  async webSocketClose(ws: WebSocket, code: number, reason: string) {
    const identity = ws.deserializeAttachment() as Identity | null;
    if (identity?.role === "reviewer")
      this.toLink(identity.linkId, { type: "leave", sid: identity.sid }, ws);
    ws.close(
      code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000,
      reason,
    );
    if (identity?.role === "reviewer") {
      await this.scheduleReviewExpiry();
      await this.tellPresence(ws);
    }
  }
}
