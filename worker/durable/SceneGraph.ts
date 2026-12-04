import { z } from "zod";
import type { Env } from "../env";
import { toScene, type SceneRow } from "../db/rows";
import {
  applyOps,
  batchSchema,
  bytes,
  MAX_SCENE_BYTES,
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
  type SceneOrigin,
} from "../../shared/scene";
import { ApiError } from "../lib/errors";
import { deriveStage, handoffSucceeded } from "../services/stage";

interface Identity {
  sceneId: string;
  userId: string;
  role: string;
}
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
  private async load(identity: Identity) {
    const row = await this.env.DB.prepare(
      "SELECT * FROM scenes WHERE id=? AND user_id=?",
    )
      .bind(identity.sceneId, identity.userId)
      .first<SceneRow>();
    if (!row) throw new ApiError(404, "Scene not found");
    return toScene(row);
  }
  private async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const identity = {
      sceneId: request.headers.get("X-Scene-Id")!,
      userId: request.headers.get("X-User-Id")!,
      role: request.headers.get("X-Scene-Role") ?? "owner",
    };
    const scene = await this.load(identity);
    if (url.pathname === "/live") {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket")
        return new Response(null, { status: 426 });
      if (this.state.getWebSockets().length >= 100)
        throw new ApiError(503, "Scene connection limit reached");
      const pair = new WebSocketPair();
      this.state.acceptWebSocket(pair[1]);
      pair[1].serializeAttachment(identity);
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    if (request.method === "DELETE") {
      await this.env.DB.prepare("DELETE FROM scenes WHERE id=? AND user_id=?")
        .bind(identity.sceneId, identity.userId)
        .run();
      for (const ws of this.state.getWebSockets())
        ws.close(1000, "Scene deleted");
      await this.state.storage.deleteAll();
      return new Response(null, { status: 204 });
    }
    if (url.pathname === "/snapshot") return Response.json(scene);
    if (url.pathname === "/notify" && request.method === "POST") {
      // Job progress for open editors (#9); no revision, nothing stored.
      const event = JSON.stringify(await request.json());
      for (const ws of this.state.getWebSockets()) {
        try {
          ws.send(event);
        } catch {
          ws.close(1011, "Reconnect");
        }
      }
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
                : "id" in op && op.id === objectId,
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
      );
    }
    return new Response(null, { status: 404 });
  }
  private async commit(
    identity: Identity,
    scene: Scene,
    raw: unknown,
    origin: SceneOrigin,
    source: string,
    metadata?: Partial<Pick<Scene,"title"|"discipline"|"bounds"|"settings">>,
  ): Promise<Response> {
    const schema=metadata ? batchSchema.extend({ops:z.array(operationSchema).max(1000)}) : batchSchema;
    const batch = schema.parse(raw);
    if (batch.baseRevision !== scene.revision)
      throw new ApiError(409, "Scene revision changed; reload and retry", {
        revision: scene.revision,
      });
    let next: Scene;
    try {
      next = applyOps(scene, batch.ops);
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
        if (
          !target.asset.startsWith(`users/${identity.userId}/`) ||
          target.asset.includes("..")
        )
          throw new ApiError(400, "Asset must belong to the scene owner");
        if (op.type === "set asset" || op.type === "add") {
          const generated = await this.env.DB.prepare(
            "SELECT id FROM generation_jobs WHERE user_id=? AND (r2_key=? OR instr(output_keys, ?) > 0) LIMIT 1",
          )
            .bind(identity.userId, target.asset, JSON.stringify(target.asset))
            .first();
          if (generated || origin !== "drawn")
            target.provenance = "visual only";
        }
      }
      if (target.kind === "world") {
        // A world is never metre-true, whoever wrote it (#12).
        target.provenance = "visual only";
        const params = target.params as Record<string, unknown>;
        for (const field of ["splatKey", "colliderKey", "meshKey"]) {
          const key = params[field];
          if (typeof key === "string" && (!key.startsWith(`users/${identity.userId}/`) || key.includes("..")))
            throw new ApiError(400, "World files must belong to the scene owner");
        }
      }
      // Editing a generated mesh's size never silently certifies its geometry.
      provenance[target.id] = target.provenance;
    }
    if (metadata) Object.assign(next,metadata);
    // Lens settings may hold R2 keys (shot thumbnails, LOD files).
    for (const key of sceneAssetKeys(next))
      if (!key.startsWith(`users/${identity.userId}/`) || key.includes(".."))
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
        provenance,
      };
    // D1 is the recovery source. Snapshot and operation log commit atomically;
    // no DO cache can acknowledge an edit which failed to mirror to D1.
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
      this.env.DB.prepare(
        "INSERT INTO scene_operations(scene_id,revision,entry) VALUES (?,?,?)",
      ).bind(scene.id, next.revision, JSON.stringify(entry)),
      this.env.DB.prepare(
        "DELETE FROM scene_operations WHERE scene_id=? AND revision<=?",
      ).bind(scene.id, next.revision - MAX_SCENE_LOG),
    ]);
    if (!result[0].meta.changes)
      throw new ApiError(409, "Scene revision changed");
    const log = await this.env.DB.prepare(
      "SELECT revision,entry FROM scene_operations WHERE scene_id=? ORDER BY revision DESC",
    )
      .bind(scene.id)
      .all<{ revision: number; entry: string }>();
    let total = 0;
    for (const row of log.results) {
      total += new TextEncoder().encode(row.entry).length;
      if (total > MAX_SCENE_LOG_BYTES && row.revision !== next.revision) {
        await this.env.DB.prepare(
          "DELETE FROM scene_operations WHERE scene_id=? AND revision<=?",
        )
          .bind(scene.id, row.revision)
          .run();
        break;
      }
    }
    // Cache failure cannot roll back a successful D1 commit. Reads recover from D1.
    try {
      await this.state.storage.put("scene", next);
    } catch (e) {
      console.error("Scene cache write failed", e);
    }
    const event = JSON.stringify(entry);
    for (const ws of this.state.getWebSockets()) {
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
      if (identity.role !== "owner") return;
      try {
        if (
          typeof message !== "string" ||
          new TextEncoder().encode(message).length > MAX_SCENE_BYTES * 2
        )
          throw new ApiError(413, "Operation batch too large");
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
  async webSocketClose(ws: WebSocket, code: number, reason: string) {
    ws.close(
      code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000,
      reason,
    );
  }
}
