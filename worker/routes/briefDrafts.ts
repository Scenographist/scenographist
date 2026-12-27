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
import { bodyLimit } from "hono/body-limit";
import {
  briefReferenceEdit, referenceConflicts, supersedeReference, withHistory,
  type BriefReferenceAssertion, type BriefReferenceLocator,
} from "../../shared/brief-reference-evidence";
import { canonicalJson, sha256Hex } from "../../shared/export/take-publication";
import type { AppEnv, Env } from "../env";
import { ApiError, badRequest, notFound } from "../lib/errors";
import { now } from "../lib/ids";
import { ownedProject, parseBody } from "./projects";
import { briefDraftKey, projectFilePrefix, usableProjectFile } from "../services/projectFiles";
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
  assertions?: BriefReferenceAssertion[];
  evidenceMutation?: string;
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

/** What a reference names, if it is there and may still be used. */
const referenceObject = (env: Env, userId: string, projectId: string, ref: DraftReference, key: string) =>
  ref.kind === "file" ? usableProjectFile(env, userId, projectId, ref.fileId) : env.BUCKET.head(key);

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
      const there = key ? await referenceObject(env, userId, projectId, ref, key) : null;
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
    ...(s.assertions ? { assertions: s.assertions, assertionConflicts: referenceConflicts(s.assertions) } : {}),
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
    !!s && !s.evidenceMutation && s.mutationId === body.mutationId && (s.base ?? s.version - 1) === body.baseVersion;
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
    body.references.map(async (ref, i) => !held.has(JSON.stringify(ref)) || !!(await referenceObject(c.env, userId, projectId, ref, keys[i]))),
  );
  await validateBreakdownReferences(c.env, userId, keys.filter((_, i) => present[i]));

  const { baseVersion, ...content } = body;
  const revision = (current?.stored.version ?? 0) + 1;
  const next: StoredDraft = {
    ...content,
    ...(stored?.assertions ? { assertions: await Promise.all(stored.assertions.map(async assertion => {
      if (assertion.locator.kind !== "brief-text" || stored.brief === body.brief) return assertion;
      const quote = textRegion(body.brief, assertion.locator);
      const digest = quote === null ? null : await sha256Hex(quote);
      return digest === assertion.digest ? assertion
        : supersedeReference(assertion, assertion.locator, digest ?? assertion.digest, revision);
    })) } : {}),
    fields: normalizeFields(body.fields),
    // After a discard the count continues from the marker, not from 1.
    version: revision,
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

function textRegion(brief: string, locator: Extract<BriefReferenceLocator, { kind: "brief-text" }>) {
  const { start, end } = locator;
  const splits = (offset: number) => /[\uDC00-\uDFFF]/.test(brief.charAt(offset));
  return start < end && end <= brief.length && !splits(start) && !splits(end)
    ? brief.slice(start, end) : null;
}

async function evidenceSource(
  env: Env, userId: string, projectId: string, brief: string, locator: BriefReferenceLocator,
) {
  if (locator.kind === "brief-text") {
    const quote = textRegion(brief, locator);
    if (quote === null || !quote.trim()) throw badRequest("The text range does not match the current brief");
    return sha256Hex(quote);
  }
  const file = await usableProjectFile(env, userId, projectId, locator.fileId);
  if (!file) throw notFound("Reference file not found in this project");
  const type = file.httpMetadata?.contentType;
  if ((locator.kind === "pdf" && type !== "application/pdf")
    || (locator.kind === "glb" && type !== "model/gltf-binary")
    || (locator.kind === "image" && !["image/png", "image/jpeg", "image/webp"].includes(type ?? "")))
    throw badRequest("The reference locator does not match the uploaded file type");
  return locator.fileId;
}

/** A source can be confirmed only while current, able to set its value, and not at odds with a confirmed one. */
async function assertConfirmable(
  env: Env, userId: string, projectId: string, brief: string,
  assertion: BriefReferenceAssertion, others: BriefReferenceAssertion[],
) {
  const digest = await evidenceSource(env, userId, projectId, brief, assertion.locator);
  if (digest !== assertion.digest) throw new ApiError(409, "Reference has changed. Bind the current source before confirming.");
  if (assertion.intent.role === "dimension"
    && (assertion.intent.metresPerUnit === null || assertion.locator.kind === "image"))
    throw badRequest("A photo or an unknown scale cannot establish a dimension");
  const conflicts = referenceConflicts([{ ...assertion, status: "confirmed" }, ...others.filter(a => a.status === "confirmed")]);
  if (conflicts.length) throw new ApiError(409, "This conflicts with a confirmed dimension", conflicts);
}

const evidencePath = "/api/projects/:id/brief-draft/assertions";
drafts.use(evidencePath, bodyLimit({ maxSize: 8192 }));
drafts.post(evidencePath, async c => {
  const userId = c.get("userId"), projectId = c.req.param("id");
  await ownedProject(c.env.DB, projectId, userId);
  const body = await parseBody(await c.req.json().catch(() => null), briefReferenceEdit);
  const key = briefDraftKey(userId, projectId), read = await readDraft(c.env, key);
  const stored = live(read);
  if (!read || !stored) throw notFound("Save a draft before binding a reference");
  const response = (draft: StoredDraft, replayed: boolean) =>
    toDraft(c.env, userId, projectId, draft).then(draft => c.json({ draft, replayed }));
  c.header("Cache-Control", "private, no-store");
  const mutation = await sha256Hex(canonicalJson(body));
  const isReplay = (value: StoredDraft) => value.mutationId === body.mutationId
    && value.evidenceMutation === mutation && value.base === body.baseVersion;
  if (isReplay(stored)) return response(stored, true);
  if (stored.version !== body.baseVersion || stored.mutationId === body.mutationId)
    throw conflict(await toDraft(c.env, userId, projectId, stored));

  const revision = stored.version + 1, change = body.change;
  let assertions = [...(stored.assertions ?? [])];
  if (change.kind === "bind" || change.kind === "rebind") {
    const decision = change.decision;
    const index = assertions.findIndex(a => a.id === decision.id);
    if (change.kind === "bind" && (assertions.length >= 24 || index >= 0))
      throw badRequest("Use a new assertion id within the draft's reference limit");
    if (change.kind === "rebind" && (index < 0 || assertions[index].status !== "needs-review"))
      throw new ApiError(409, "Only an assertion awaiting review can be rebound");
    const digest = await evidenceSource(c.env, userId, projectId, stored.brief, decision.locator);
    const bound = { ...decision, confidence: "unverified" as const, digest, draftRevision: revision, status: "suggested" as const };
    if (index < 0) assertions.push(bound);
    else assertions[index] = { ...bound, previous: assertions[index].previous };
  } else if (change.kind === "replace-file") {
    if (change.oldFileId === change.newFileId) throw badRequest("Choose a different replacement file");
    const affected = assertions.filter(a => a.locator.kind !== "brief-text"
      && a.locator.fileId === change.oldFileId && a.status !== "dismissed");
    if (!affected.length) throw notFound("No current assertions depend on this reference");
    const replacements = await Promise.all(affected.map(async assertion => {
      if (assertion.locator.kind === "brief-text") throw badRequest("A file locator is required");
      const locator = { ...assertion.locator, fileId: change.newFileId };
      const digest = await evidenceSource(c.env, userId, projectId, stored.brief, locator);
      return supersedeReference(assertion, locator, digest, revision);
    }));
    const byId = new Map(replacements.map(a => [a.id, a]));
    assertions = assertions.map(a => byId.get(a.id) ?? a);
  } else if (change.kind === "review") {
    const index = assertions.findIndex(a => a.id === change.id);
    if (index < 0) throw notFound("Reference assertion not found");
    const assertion = assertions[index];
    if (change.decision === "confirm")
      await assertConfirmable(c.env, userId, projectId, stored.brief, assertion, assertions.filter(a => a.id !== change.id));
    assertions[index] = { ...assertion, rationale: change.rationale,
      confidence: change.decision === "confirm" ? "designer-attested" : assertion.confidence,
      status: change.decision === "confirm" ? "confirmed" : "dismissed" };
  } else if (change.kind === "resolve") {
    const conflicting = referenceConflicts(assertions).some(({ assertions: pair }) =>
      pair.includes(change.keep) && pair.includes(change.drop) && change.keep !== change.drop);
    if (!conflicting) throw new ApiError(409, "These two sources no longer conflict. Review the current draft.");
    const keep = assertions.find(a => a.id === change.keep)!;
    await assertConfirmable(c.env, userId, projectId, stored.brief, keep,
      assertions.filter(a => a.id !== change.keep && a.id !== change.drop));
    // Both sides keep their earlier status and rationale in their history.
    assertions = assertions.map(a => a.id === change.keep
      ? { ...a, previous: withHistory(a), status: "confirmed", confidence: "designer-attested", rationale: change.rationale }
      : a.id === change.drop
        ? { ...a, previous: withHistory(a), status: "dismissed", rationale: change.rationale } : a);
  }
  const next: StoredDraft = { ...stored, version: revision, base: body.baseVersion,
    mutationId: body.mutationId, evidenceMutation: mutation, updatedAt: now(), assertions };
  const written = await c.env.BUCKET.put(key, JSON.stringify(next), {
    httpMetadata: { contentType: "application/json" }, onlyIf: { etagMatches: read.etag },
  });
  if (!written) {
    const raced = live(await readDraft(c.env, key));
    if (raced && isReplay(raced)) return response(raced, true);
    throw conflict(raced ? await toDraft(c.env, userId, projectId, raced) : null);
  }
  return response(next, false);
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
