/**
 * Brief drafts (#134). One draft per project, owner-only, stored as JSON in R2
 * at users/{uid}/projects/{pid}/brief-draft.json (no migration). See
 * docs/brief-drafts.md.
 *
 *   GET    /api/projects/:id/brief-draft             the draft, or 404
 *   PUT    /api/projects/:id/brief-draft             compare-and-set by version
 *   DELETE /api/projects/:id/brief-draft?version=N   compare-and-delete
 *
 * Another user's project answers 404, like Files (#173). Nothing here calls a
 * model or creates a breakdown.
 */
import { Hono } from "hono";
import type { AppEnv, Env } from "../env";
import { ApiError, badRequest, notFound } from "../lib/errors";
import { now } from "../lib/ids";
import { ownedProject, parseBody } from "./projects";
import { briefDraftKey, projectFilePrefix } from "../services/projectFiles";
import { validateBreakdownReferences } from "../services/breakdown-references";
import {
  normalizeFields,
  putBriefDraftSchema,
  type BriefDraft,
  type BriefDraftReference,
  type DraftReference,
  type PutBriefDraft,
} from "../../shared/brief-draft";

/** What R2 holds: the request's content plus version and last mutation id. */
interface StoredDraft extends Omit<PutBriefDraft, "baseVersion"> {
  version: number;
  updatedAt: string;
}

/** POST /api/assets keys: users/{uid}/{YYYY-MM-DD}/asset-{id}.{ext}. */
const assetKeyPattern = (userId: string) =>
  new RegExp(`^users/${userId.replace(/[^A-Za-z0-9_-]/g, "\\$&")}/\\d{4}-\\d{2}-\\d{2}/asset-[A-Za-z0-9-]+\\.(png|jpg|webp)$`);

/**
 * The owner-scoped R2 key a reference names, or a 400. The client never
 * supplies a key for a project file: it is built from the draft's own project.
 */
function resolveReference(userId: string, projectId: string, ref: DraftReference): string {
  if (ref.kind === "file") return projectFilePrefix(userId, projectId) + ref.fileId;
  if (!assetKeyPattern(userId).test(ref.key)) throw badRequest("Reference image must belong to you");
  return ref.key;
}

async function readDraft(env: Env, key: string) {
  const object = await env.BUCKET.get(key);
  if (!object) return null;
  return { etag: object.etag, stored: (await object.json()) as StoredDraft };
}

async function toDraft(env: Env, userId: string, projectId: string, s: StoredDraft): Promise<BriefDraft> {
  const references: BriefDraftReference[] = await Promise.all(
    s.references.map(async (ref) => {
      let key: string | null = null;
      try {
        key = resolveReference(userId, projectId, ref);
      } catch {
        // Stored references were checked on save; treat anything else as gone.
      }
      const there = key ? await env.BUCKET.head(key) : null;
      return { ref, status: there ? "ready" : "missing", key: there ? key : null } as BriefDraftReference;
    }),
  );
  return {
    projectId,
    version: s.version,
    brief: s.brief,
    discipline: s.discipline,
    references,
    ...(s.fixedDimensions ? { fixedDimensions: s.fixedDimensions } : {}),
    fields: s.fields,
    updatedAt: s.updatedAt,
  };
}

const conflict = (draft: BriefDraft | null) =>
  new ApiError(409, "This draft changed in another tab. Reload it before saving.", { draft });

const drafts = new Hono<AppEnv>();

drafts.get("/api/projects/:id/brief-draft", async (c) => {
  const userId = c.get("userId"),
    projectId = c.req.param("id");
  await ownedProject(c.env.DB, projectId, userId);
  const current = await readDraft(c.env, briefDraftKey(userId, projectId));
  if (!current) throw notFound("No draft for this project");
  c.header("Cache-Control", "private, no-store");
  return c.json(await toDraft(c.env, userId, projectId, current.stored));
});

drafts.put("/api/projects/:id/brief-draft", async (c) => {
  const userId = c.get("userId"),
    projectId = c.req.param("id");
  await ownedProject(c.env.DB, projectId, userId);
  const body = await parseBody(await c.req.json().catch(() => null), putBriefDraftSchema);
  const key = briefDraftKey(userId, projectId);
  const current = await readDraft(c.env, key);

  // A retry of a write whose response was lost: same mutation, already applied.
  const replay = (s: StoredDraft | undefined) =>
    s && s.mutationId === body.mutationId && s.version === body.baseVersion + 1;
  if (current && replay(current.stored)) {
    return c.json({ draft: await toDraft(c.env, userId, projectId, current.stored), replayed: true });
  }
  if ((current?.stored.version ?? 0) !== body.baseVersion) {
    throw conflict(current ? await toDraft(c.env, userId, projectId, current.stored) : null);
  }

  // Ownership, type, size, uniqueness and signature, exactly as a breakdown
  // will check them, so a saved draft never holds a reference it cannot send.
  const keys = body.references.map((ref) => resolveReference(userId, projectId, ref));
  if (new Set(keys).size !== keys.length) throw badRequest("Choose each reference image only once");
  // A reference the draft already held whose upload or file was deleted since
  // is kept as "missing" rather than blocking every later save. New references,
  // and held ones that still exist, pass the breakdown's checks as before.
  const held = new Set((current?.stored.references ?? []).map((ref) => JSON.stringify(ref)));
  const present = await Promise.all(
    body.references.map(async (ref, i) => !held.has(JSON.stringify(ref)) || !!(await c.env.BUCKET.head(keys[i]))),
  );
  await validateBreakdownReferences(c.env, userId, keys.filter((_, i) => present[i]));

  const { baseVersion, ...content } = body;
  const next: StoredDraft = {
    ...content,
    fields: normalizeFields(body.fields),
    version: baseVersion + 1,
    updatedAt: now(),
  };
  // The version check above and this conditional put make the write atomic:
  // if another write landed in between, the put is refused.
  const written = await c.env.BUCKET.put(key, JSON.stringify(next), {
    httpMetadata: { contentType: "application/json" },
    onlyIf: current ? { etagMatches: current.etag } : { etagDoesNotMatch: "*" },
  });
  if (!written) {
    const raced = await readDraft(c.env, key);
    if (raced && replay(raced.stored))
      return c.json({ draft: await toDraft(c.env, userId, projectId, raced.stored), replayed: true });
    throw conflict(raced ? await toDraft(c.env, userId, projectId, raced.stored) : null);
  }
  return c.json({ draft: await toDraft(c.env, userId, projectId, next), replayed: false }, current ? 200 : 201);
});

drafts.delete("/api/projects/:id/brief-draft", async (c) => {
  const userId = c.get("userId"),
    projectId = c.req.param("id");
  await ownedProject(c.env.DB, projectId, userId);
  const version = Number(c.req.query("version"));
  if (!Number.isSafeInteger(version) || version < 1) throw badRequest("version: the draft version you are discarding");
  const key = briefDraftKey(userId, projectId);
  const current = await readDraft(c.env, key);
  // Already gone (a retried discard, or another tab's): nothing to do.
  if (!current) return c.body(null, 204);
  if (current.stored.version !== version) throw conflict(await toDraft(c.env, userId, projectId, current.stored));
  await c.env.BUCKET.delete(key);
  return c.body(null, 204);
});

export default drafts;
