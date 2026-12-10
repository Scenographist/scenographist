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
  /** The `baseVersion` this write was made from (absent on drafts saved before it was kept). */
  base?: number;
  /**
   * A discard leaves this content-free marker instead of removing the object,
   * so a discard is a compare-and-set like a save and versions keep counting:
   * a tab still holding a discarded draft's version can never match a fresh
   * draft. Reads treat it as no draft. Deleting the project removes it.
   */
  discarded?: true;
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
/** The stored draft, unless there is none or it was discarded. */
const live = (read: Awaited<ReturnType<typeof readDraft>>) => (read && !read.stored.discarded ? read.stored : null);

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
  const current = live(await readDraft(c.env, briefDraftKey(userId, projectId)));
  if (!current) throw notFound("No draft for this project");
  c.header("Cache-Control", "private, no-store");
  return c.json(await toDraft(c.env, userId, projectId, current));
});

drafts.put("/api/projects/:id/brief-draft", async (c) => {
  const userId = c.get("userId"),
    projectId = c.req.param("id");
  await ownedProject(c.env.DB, projectId, userId);
  const body = await parseBody(await c.req.json().catch(() => null), putBriefDraftSchema);
  const key = briefDraftKey(userId, projectId);
  const current = await readDraft(c.env, key), stored = live(current);

  // A retry of a write whose response was lost: same mutation, already applied.
  const replay = (s: StoredDraft | null) =>
    !!s && s.mutationId === body.mutationId && (s.base ?? s.version - 1) === body.baseVersion;
  if (replay(stored)) {
    return c.json({ draft: await toDraft(c.env, userId, projectId, stored!), replayed: true });
  }
  // No draft (never saved, or discarded) is version 0 to the client.
  if ((stored?.version ?? 0) !== body.baseVersion) {
    throw conflict(stored ? await toDraft(c.env, userId, projectId, stored) : null);
  }

  // Ownership, type, size, uniqueness and signature, exactly as a breakdown
  // will check them, so a saved draft never holds a reference it cannot send.
  const keys = body.references.map((ref) => resolveReference(userId, projectId, ref));
  if (new Set(keys).size !== keys.length) throw badRequest("Choose each reference image only once");
  // A reference the draft already held whose upload or file was deleted since
  // is kept as "missing" rather than blocking every later save. New references,
  // and held ones that still exist, pass the breakdown's checks as before.
  const held = new Set((stored?.references ?? []).map((ref) => JSON.stringify(ref)));
  const present = await Promise.all(
    body.references.map(async (ref, i) => !held.has(JSON.stringify(ref)) || !!(await c.env.BUCKET.head(keys[i]))),
  );
  await validateBreakdownReferences(c.env, userId, keys.filter((_, i) => present[i]));

  const { baseVersion, ...content } = body;
  const next: StoredDraft = {
    ...content,
    fields: normalizeFields(body.fields),
    // After a discard the count continues from the marker, not from 1.
    version: (current?.stored.version ?? 0) + 1,
    base: baseVersion,
    updatedAt: now(),
  };
  // The version check above and this conditional put make the write atomic:
  // if another write landed in between, the put is refused.
  const written = await c.env.BUCKET.put(key, JSON.stringify(next), {
    httpMetadata: { contentType: "application/json" },
    onlyIf: current ? { etagMatches: current.etag } : { etagDoesNotMatch: "*" },
  });
  if (!written) {
    const raced = live(await readDraft(c.env, key));
    if (replay(raced)) return c.json({ draft: await toDraft(c.env, userId, projectId, raced!), replayed: true });
    throw conflict(raced ? await toDraft(c.env, userId, projectId, raced) : null);
  }
  return c.json({ draft: await toDraft(c.env, userId, projectId, next), replayed: false }, stored ? 200 : 201);
});

drafts.delete("/api/projects/:id/brief-draft", async (c) => {
  const userId = c.get("userId"),
    projectId = c.req.param("id");
  await ownedProject(c.env.DB, projectId, userId);
  const version = Number(c.req.query("version"));
  if (!Number.isSafeInteger(version) || version < 1) throw badRequest("version: the draft version you are discarding");
  const key = briefDraftKey(userId, projectId);
  const current = await readDraft(c.env, key), stored = live(current);
  // Already gone (a retried discard, or another tab's): nothing to do.
  if (!stored) return c.body(null, 204);
  if (stored.version !== version) throw conflict(await toDraft(c.env, userId, projectId, stored));
  // R2 has no conditional delete, so the discard is a conditional write of the
  // marker on the etag just read: a save that landed in between wins, and this
  // discard is refused instead of removing an acknowledged save.
  const marker: StoredDraft = {
    discarded: true, version: stored.version + 1, mutationId: "", updatedAt: now(),
    brief: "", discipline: null, references: [], fields: {},
  };
  const written = await c.env.BUCKET.put(key, JSON.stringify(marker), {
    httpMetadata: { contentType: "application/json" },
    onlyIf: { etagMatches: current!.etag },
  });
  if (!written) {
    const raced = live(await readDraft(c.env, key));
    if (raced) throw conflict(await toDraft(c.env, userId, projectId, raced));
  }
  return c.body(null, 204);
});

export default drafts;
