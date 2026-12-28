import { isOwnerSceneMedia } from "../lib/scene-media-access";
/** Takes routes (#10). Every query is scoped by user id; another user's ids return 404. */
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { parseBody } from "./projects";
import { ApiError, badRequest } from "../lib/errors";
import { ownedScene } from "../services/scene";
import {
  branchTake,
  createTake,
  getTake,
  listTakes,
  ownedTake,
  restoreTake,
  setTakePointers,
} from "../services/takes";
import { readCompiledNativeTake, readNativeTake, readNativeTakeFile, readNativeTakeScore, sealNativeTake } from "../services/native-takes";
import { nativeCellsFromTake } from "../../shared/native-cells/frozen-world";
import { diffScenes, summarise } from "../../shared/takes";
import { revisionDelta } from "../../shared/revision-components";

const createSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    summary: z.string().min(1).max(300).optional(),
  })
  .strict();
const patchSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    thumbnailKey: z.string().min(1).max(1024).optional(),
  })
  .strict()
  .refine((v) => v.name !== undefined || v.thumbnailKey !== undefined, "Nothing to change");
const branchSchema = z
  .object({ name: z.string().min(1).max(200).optional(), baseRevision: z.number().int().nonnegative().optional() })
  .strict();
const restoreSchema = z.object({ baseRevision: z.number().int().nonnegative().optional() }).strict();
const empty = z.object({}).strict();
const sealSchema = z.object({ proxies: z.array(z.string().min(1).max(100)).max(1000).optional() }).strict();
const body = async (c: { req: { json: () => Promise<unknown> } }) =>
  (await c.req.json().catch(() => ({}))) ?? {};

const takes = new Hono<AppEnv>();

takes.get("/api/scenes/:id/takes", async (c) => {
  await ownedScene(c.env.DB, c.req.param("id"), c.get("userId"));
  return c.json(await listTakes(c.env, c.get("userId"), c.req.param("id")));
});

takes.post("/api/scenes/:id/takes", async (c) => {
  const input = await parseBody(await body(c), createSchema);
  await ownedScene(c.env.DB, c.req.param("id"), c.get("userId"));
  return c.json(await createTake(c.env, c.get("userId"), c.req.param("id"), input), 201);
});

takes.get("/api/takes/:id", async (c) =>
  c.json(await getTake(c.env, c.get("userId"), c.req.param("id"))),
);

takes.post("/api/takes/:id/native-world/v1", async (c) => {
  const { proxies } = await parseBody(await body(c), sealSchema);
  return c.json(await sealNativeTake(c.env, c.get("userId"), c.req.param("id"), proxies));
});

takes.get("/api/takes/:id/native-world/v1", async (c) =>
  c.json(await readNativeTake(c.env, c.get("userId"), c.req.param("id"))),
);

takes.get("/api/takes/:id/native-world/v1/score", async (c) =>
  c.json(await readNativeTakeScore(c.env, c.get("userId"), c.req.param("id")), 200, { "Cache-Control": "private, no-store" }),
);

takes.get("/api/takes/:id/native-world/v1/compiled", async (c) => {
  const result = await readCompiledNativeTake(c.env, c.get("userId"), c.req.param("id"));
  return new Response(Uint8Array.from(result.bytes), {
    headers: { "Content-Type": "application/json", ETag: `"${result.digest}"`, "Cache-Control": "private, no-store" },
  });
});

takes.get("/api/takes/:id/native-world/v1/cells", async (c) => {
  const { manifest } = await readNativeTake(c.env, c.get("userId"), c.req.param("id"));
  try {
    return c.json(nativeCellsFromTake(manifest));
  } catch (error) {
    throw new ApiError(422, error instanceof Error ? error.message : "Native world cannot be partitioned");
  }
});

takes.get("/api/takes/:id/native-world/v1/files/:digest", async (c) => {
  const file = await readNativeTakeFile(c.env, c.get("userId"), c.req.param("id"), c.req.param("digest"));
  return new Response(file.bytes instanceof ReadableStream ? file.bytes : Uint8Array.from(file.bytes), {
    headers: { "Content-Type": file.mediaType, "Content-Disposition": "attachment", "Cache-Control": "private, no-store" },
  });
});

takes.patch("/api/takes/:id", async (c) => {
  const input = await parseBody(await body(c), patchSchema);
  const userId = c.get("userId");
  const take = await ownedTake(c.env, userId, c.req.param("id"));
  if (
    input.thumbnailKey !== undefined &&
    !isOwnerSceneMedia(userId, input.thumbnailKey)
  )
    throw badRequest("Thumbnail must be one of your assets");
  await c.env.DB.prepare(
    "UPDATE takes SET name = COALESCE(?, name), thumbnail_r2_key = COALESCE(?, thumbnail_r2_key) WHERE id = ? AND user_id = ?",
  )
    .bind(input.name ?? null, input.thumbnailKey ?? null, take.id, userId)
    .run();
  return c.json(await getTake(c.env, userId, take.id, false));
});

takes.post("/api/takes/:id/restore", async (c) => {
  const { baseRevision } = await parseBody(await body(c), restoreSchema);
  return c.json(await restoreTake(c.env, c.get("userId"), c.req.param("id"), baseRevision));
});

takes.post("/api/takes/:id/branch", async (c) => {
  const input = await parseBody(await body(c), branchSchema);
  return c.json(await branchTake(c.env, c.get("userId"), c.req.param("id"), input), 201);
});

takes.post("/api/takes/:id/approve", async (c) => {
  await parseBody(await body(c), empty);
  const userId = c.get("userId");
  const take = await ownedTake(c.env, userId, c.req.param("id"));
  await setTakePointers(c.env, userId, take.scene_id, (p) => ({ ...p, approvedTakeId: take.id }));
  return c.json(await getTake(c.env, userId, take.id, false));
});

/** Differences from take :id to take :other, as plain operations. */
takes.get("/api/takes/:id/diff/:other", async (c) => {
  const userId = c.get("userId");
  const [a, b] = await Promise.all([
    ownedTake(c.env, userId, c.req.param("id")),
    ownedTake(c.env, userId, c.req.param("other")),
  ]);
  if (a.scene_id !== b.scene_id) throw badRequest("Takes belong to different scenes");
  const differences = diffScenes(JSON.parse(a.snapshot), JSON.parse(b.snapshot));
  return c.json({ differences, summary: summarise(differences) });
});

/** Component lines from take :id to take :other, keyed by object (#572). No prices. */
takes.get("/api/takes/:id/components/:other", async (c) => {
  const userId = c.get("userId");
  const [a, b] = await Promise.all([
    ownedTake(c.env, userId, c.req.param("id")),
    ownedTake(c.env, userId, c.req.param("other")),
  ]);
  if (a.scene_id !== b.scene_id) throw badRequest("Takes belong to different scenes");
  return c.json(revisionDelta({ takeId: a.id, scene: JSON.parse(a.snapshot) }, { takeId: b.id, scene: JSON.parse(b.snapshot) }));
});

export default takes;
