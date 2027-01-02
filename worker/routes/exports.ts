/**
 * Handoff packages (#20). Plan returns the exact file tree without writing;
 * create freezes the scene, inserts one export_files row per planned file and
 * the dispatch intent in one batch, then enqueues one message per file plus a
 * final message (resumed by services/export/dispatch.ts after a fault). Packages and files are
 * readable only by their owner (404 otherwise).
 */
import { requireEntitlement } from "../services/entitlements";
import { hasShots } from "../../shared/export/shot-list-csv";
import { publishExport } from "../services/feed";
import { hasTiming } from "../../shared/export/timing-files";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Env } from "../env";
import type { Scene } from "../../shared/scene";
import { parseBody } from "./projects";
import { rateLimit } from "../middleware/rateLimit";
import { ownedScene, sceneRequest } from "../services/scene";
import { id, now } from "../lib/ids";
import { ApiError, badRequest, notFound } from "../lib/errors";
import { inspectRig, MvrValidationError } from "../../shared/export/mvr";
import { inspectSiteOpenings } from "../services/export/ifc-site";
import { inspectIfc, IfcValidationError } from "../services/export/ifc-geometry";
import { loadExtras, planPackage } from "../services/export/manifest";
import { splitOptions } from "../services/export/package-info";
import { packageTargets } from "../services/export/target-status";
import { markHandedOff } from "../services/export/handler";
import { PACK_KINDS, parseTakeSource, type PackKind, type TakeSource } from "../services/export/registry";
import { ENGINE_TARGETS } from "../services/export/contributors";
import { contentType } from "../services/export/handler";
import { dispatchIntent, dispatchPackage, packageForRequest, registerExportRecovery } from "../services/export/dispatch";
import { ownedTake } from "../services/takes";
import { exportScene, optionWarnings, packOptionFields } from "../services/export/options";
import { packageValidation } from "../services/export/validation";
import type { PackageRow } from "../services/export/receipts";
import type { Digests } from "../services/export/digests";
import { zipSize, zipStream, ZipTooLargeError, ZipEntryNameError, type ZipEntry } from "../lib/zip";
import { CANCELLED_FILE, CANCELLED_PACKAGE } from "../services/export/handler";
import { expiredMessage, expiryStatements, packageExpiry, type LifetimeRow } from "../services/export/lifetime";
import { userRoot } from "../lib/storage-keys";

export const exportRequestSchema = z
  .object({
    kind: z.enum(PACK_KINDS as [PackKind, ...PackKind[]]),
    options: z
      .object({
        target: z.enum(ENGINE_TARGETS).optional(),
        /** Export a take's snapshot (#10) instead of the live scene. */
        takeId: z.string().min(1).max(100).optional(),
        /** Per-pack options (#160); each absent option keeps today's package. */
        ...packOptionFields,
      })
      .strict()
      .prefault({}),
  })
  .strict();

/**
 * The scene to export and, for a take, its identity from the same row read
 * (#488): the name, number and revision every file of the package will state.
 */
async function snapshot(env: Env, userId: string, sceneId: string, takeId?: string): Promise<{ scene: Scene; take?: TakeSource }> {
  if (takeId) {
    const take = await ownedTake(env, userId, takeId);
    if (take.scene_id !== sceneId) throw notFound("Take not found");
    return {
      scene: JSON.parse(take.snapshot) as Scene,
      take: { id: take.id, number: take.number, name: take.name, revision: take.scene_revision },
    };
  }
  const res = await sceneRequest(env, userId, sceneId, "/snapshot");
  if (!res.ok) throw notFound("Scene not found");
  return { scene: (await res.json()) as Scene };
}

export type ExportRequest = z.infer<typeof exportRequestSchema>;
/** What a package would hold, without writing anything. */
export async function planExport(env: Env, userId: string, sceneId: string, body: ExportRequest) {
  await ownedScene(env.DB, sceneId, userId);
  const { scene, take } = await snapshot(env, userId, sceneId, body.options.takeId);
  // The snapshot is stored as read; options are applied again at write time.
  const exported = exportScene(scene, body.options);
  if (body.kind === "stage") {
    try { inspectRig(exported); }
    catch (error) {
      if (error instanceof MvrValidationError) throw badRequest(error.message);
      throw error;
    }
  }
  if(body.kind==='bim') {
    try {inspectIfc(exported); if (body.options.ifcSite) inspectSiteOpenings(exported);}catch(error){if(error instanceof IfcValidationError)throw badRequest(error.message);throw error;}
  }
  // Capture the writer profile with the request so a queued legacy package cannot mix revisions after a rollout.
  const profiled = body.kind === "engine" && body.options.target ? { ...body.options, engineWriterProfile: 3 }
    : body.kind === "engine" ? body.options
    : { ...body.options, openingWriterProfile: 1, ...(body.kind === "bim" ? { ifcWriterProfile: 2 } : {}),
      ...(body.kind === "previs" && hasShots(exported) ? { shotListWriterProfile: 1 } : {}) };
  // An engine request without a target keeps the files it always had.
  const options = body.kind === "engine" && !body.options.target ? profiled
    : { ...profiled, ...(hasTiming(exported) ? { timingWriterProfile: 1 } : {}), packageInfoProfile: 1 };
  const extras = await loadExtras({ env, userId, sceneId, options, scene: exported, take }, body.kind);
  const result = planPackage(exported, body.kind, extras, body.options);
  const extra = optionWarnings(body.kind, body.options, scene, exported);
  if (extra.length) result.warnings.push(...extra);
  const contents = packageTargets(body.kind, result.targets, { original: scene, exported, extras, options: body.options, files: result.files });
  return { scene, take, options, plan: { ...result, ...contents } };
}

/** The status the API reports: a cancelled package reads 'cancelled' (#160). */
const packageStatus = (pkg: { status: string; cancelled_at?: string | null }) =>
  pkg.cancelled_at ? "cancelled" : pkg.status;

export function requestedOptions(stored: string) {
  return splitOptions(JSON.parse(stored)).settings;
}

/**
 * Packages one project may have queued or running at once (#577): one of each
 * kind. A burst is refused before any file is queued; finished packages, and
 * reading or cancelling any package, are never affected.
 */
export const MAX_OPEN_EXPORTS_PER_PROJECT = 4;
const OPEN_EXPORTS = `SELECT COUNT(*) FROM export_packages p JOIN scenes s ON s.id = p.scene_id
  WHERE p.user_id = ? AND s.project_id = (SELECT project_id FROM scenes WHERE id = ?) AND p.status IN ('queued','running')`;
const tooManyExports = () =>
  new ApiError(429, `This project already has ${MAX_OPEN_EXPORTS_PER_PROJECT} exports in progress. Wait for one to finish or cancel one, then export again.`);

const exportsApp = new Hono<AppEnv>();

exportsApp.post("/api/scenes/:id/exports/plan", async (c) => {
  const body = await parseBody(await c.req.json().catch(() => null), exportRequestSchema);
  const { plan: result } = await planExport(c.env, c.get("userId"), c.req.param("id"), body);
  return c.json(result);
});

/**
 * Create a package and start writing it. Returns its id at once; the queue
 * writes the files. The export route and the connector tool (#1287) call this.
 * `requestKey` is the caller's Idempotency-Key.
 */
export async function createExport(env: Env, userId: string, sceneId: string, body: ExportRequest, requestKey?: string) {
  const { scene, take, options, plan: result } = await planExport(env, userId, sceneId, body);
  // The caller's Idempotency-Key, when sent, names this request (#469): a
  // repeat answers with the package the first attempt created. The key belongs
  // to that request: used again for another scene, kind or options it is
  // refused (409) rather than answered with a package for something else.
  const key = requestKey?.trim();
  if (key !== undefined && (!key || key.length > 200)) throw badRequest("Idempotency-Key must be 1 to 200 characters");
  const replay = async () => {
    const existing = key ? await packageForRequest(env.DB, userId, key) : null;
    if (existing && (existing.scene_id !== sceneId || existing.kind !== body.kind || JSON.stringify(requestedOptions(existing.options)) !== JSON.stringify(body.options)))
      throw new ApiError(409, "This Idempotency-Key was already used for a different export request");
    return existing ? { id: existing.id, status: packageStatus(existing) } : null;
  };
  const earlier = await replay();
  if (earlier) return earlier;
  await requireEntitlement(env, userId, "export.kinds", body.kind);
  const full = async () =>
    ((await env.DB.prepare(OPEN_EXPORTS).bind(userId, sceneId).first<number>("COUNT(*)")) ?? 0) >= MAX_OPEN_EXPORTS_PER_PROJECT;
  if (result.files.length && (await full())) throw tooManyExports();
  const packageId = id("exp");
  const prefix = `${userRoot(userId)}exports/${packageId}/`;
  const time = now();
  const files = result.files.map((f) => ({ ...f, id: id("expf"), r2Key: prefix + f.path }));
  // Recovery is registered before any row exists, closing the window between
  // the insert and the sends (as generation jobs do).
  await registerExportRecovery(env, packageId);
  try {
    // One transaction: the package, its file rows and the dispatch intent.
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO export_packages (id, user_id, scene_id, kind, options, snapshot, take_source, status, r2_prefix, created_at, updated_at) " +
          // Checked again here: two requests can both pass the check above. With
          // no package row, the file rows fail their foreign key and nothing is written.
          `SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ? = 0 OR (${OPEN_EXPORTS}) < ?`,
      ).bind(
        packageId,
        userId,
        sceneId,
        body.kind,
        JSON.stringify(options),
        JSON.stringify(scene),
        // Captured once, with the snapshot; the writers never read the take row again.
        take ? JSON.stringify(take) : null,
        files.length ? "queued" : "succeeded",
        prefix,
        time,
        time,
        files.length,
        userId,
        sceneId,
        MAX_OPEN_EXPORTS_PER_PROJECT,
      ),
      ...files.map((f) =>
        env.DB.prepare(
          "INSERT INTO export_files (id, package_id, path, writer, size_bytes, fidelity, r2_key, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'queued')",
        ).bind(f.id, packageId, f.path, f.writer, f.estimatedBytes, f.fidelity, f.r2Key),
      ),
      dispatchIntent(env.DB, { packageId, userId, requestId: key ?? id("expreq"), files: files.length, time }),
      ...expiryStatements(env, packageId, time),
    ]);
  } catch (error) {
    // A concurrent request with the same key won the insert.
    const winner = await replay();
    if (winner) return winner;
    if (files.length && (await full())) throw tooManyExports();
    throw error;
  }
  // From here the package exists and the caller always receives its id. A
  // failed send or handoff is finished by the recovery alarm and the final
  // message, without the caller retrying.
  try {
    // A package with no files is already succeeded; the scene is handed off now.
    if (!files.length) await markHandedOff(env, packageId);
    await dispatchPackage(env, packageId);
  } catch (error) {
    console.error(`Export dispatch deferred for ${packageId}:`, error);
  }
  return { id: packageId, status: files.length ? "queued" : "succeeded" };
}

exportsApp.post("/api/scenes/:id/exports", rateLimit("RL_GENERATION"), async (c) => {
  const body = await parseBody(await c.req.json().catch(() => null), exportRequestSchema);
  return c.json(await createExport(c.env, c.get("userId"), c.req.param("id"), body, c.req.header("Idempotency-Key")), 202);
});

/**
 * What a package was frozen from (#140), read from its own snapshot and take
 * record, never from the live scene. The take row is joined only to say
 * whether the take still exists, and for packages stored before the record.
 */
const FROZEN = `json_extract(p.snapshot, '$.revision') AS source_revision, json_extract(p.snapshot, '$.bounds') AS source_bounds,
  json_extract(p.snapshot, '$.settings."lens-arch".units') AS source_units,
  json_extract(p.options, '$.takeId') AS take_id, t.number AS take_number, t.name AS take_name, t.scene_revision AS take_revision`;
const FROZEN_TAKE = "LEFT JOIN takes t ON t.id = json_extract(p.options, '$.takeId') AND t.user_id = p.user_id";
interface FrozenRow {
  take_source?: string | null;
  source_revision: number;
  source_bounds: string;
  source_units: string | null;
  take_id: string | null;
  take_number: number | null;
  take_name: string | null;
  take_revision: number | null;
}
function frozenSource(row: FrozenRow) {
  const take = parseTakeSource(row.take_source);
  return {
    revision: row.source_revision,
    bounds: JSON.parse(row.source_bounds) as Scene["bounds"],
    units: row.source_units === "imperial" ? ("imperial" as const) : ("metric" as const),
    take: row.take_id
      ? {
          id: row.take_id,
          number: take?.number ?? row.take_number,
          name: take?.name ?? row.take_name,
          revision: take?.revision ?? row.take_revision ?? row.source_revision,
          available: row.take_number !== null,
          recorded: !!take,
        }
      : null,
  };
}

/** Packages in one page of a scene's history. Each reads its stored folder once. */
export const HISTORY_PAGE = 10;
async function storedKeys(bucket: R2Bucket, prefix: string) {
  const keys = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, cursor });
    for (const o of page.objects) keys.add(o.key);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return keys;
}

/**
 * A scene's packages, newest first (#140): destination, options, frozen
 * source, state, dates and how many written files are no longer stored.
 * Owner only and read only. `?before=<package id>` gives the next page.
 */
exportsApp.get("/api/scenes/:id/export-history", async (c) => {
  const userId = c.get("userId"),
    sceneId = c.req.param("id"),
    before = c.req.query("before");
  await ownedScene(c.env.DB, sceneId, userId);
  const { results: rows } = await c.env.DB.prepare(
    `SELECT p.id, p.kind, p.options, p.status, p.error, p.cancelled_at, p.created_at, p.updated_at, p.r2_prefix, p.take_source, p.expires_at, p.expired_at, ${FROZEN}
     FROM export_packages p ${FROZEN_TAKE} WHERE p.user_id = ? AND p.scene_id = ?${
       before ? " AND (p.created_at, p.id) < (SELECT created_at, id FROM export_packages WHERE id = ? AND user_id = ? AND scene_id = ?)" : ""
     } ORDER BY p.created_at DESC, p.id DESC LIMIT ?`,
  )
    .bind(userId, sceneId, ...(before ? [before, userId, sceneId] : []), HISTORY_PAGE + 1)
    .all<FrozenRow & LifetimeRow & { kind: string; options: string; status: string; error: string | null; cancelled_at: string | null; created_at: string; updated_at: string }>();
  const page = rows.slice(0, HISTORY_PAGE);
  const packages = await Promise.all(
    page.map(async (pkg) => {
      const { results: files } = await c.env.DB.prepare("SELECT path, r2_key, status FROM export_files WHERE package_id = ? ORDER BY path")
        .bind(pkg.id)
        .all<{ path: string; r2_key: string; status: string }>();
      const written = files.filter((f) => f.status === "succeeded");
      const stored = written.length ? await storedKeys(c.env.BUCKET, pkg.r2_prefix) : new Set<string>();
      const missing = written.filter((f) => !stored.has(f.r2_key)).map((f) => f.path);
      return {
        id: pkg.id,
        kind: pkg.kind,
        options: requestedOptions(pkg.options) as Record<string, unknown>,
        status: packageStatus(pkg),
        error: pkg.error,
        createdAt: pkg.created_at,
        updatedAt: pkg.updated_at,
        expiry: await packageExpiry(c.env, pkg),
        source: frozenSource(pkg),
        files: { total: files.length, written: written.length, missing: missing.length, missingPaths: missing.slice(0, 3) },
      };
    }),
  );
  return c.json({ packages, next: rows.length > HISTORY_PAGE ? page[page.length - 1].id : null });
});

export async function ownedPackage(db: D1Database, packageId: string, userId: string) {
  const row = await db
    .prepare("SELECT * FROM export_packages WHERE id = ? AND user_id = ?")
    .bind(packageId, userId)
    .first<PackageRow & { error: string | null; created_at: string; updated_at: string }>();
  if (!row) throw notFound("Package not found");
  return row;
}

/**
 * Cancel a queued or running package (#160). Files not yet written are marked
 * cancelled and the queue consumer skips them; written files stay available.
 * Owner only (404 otherwise); a finished package cannot be cancelled (409).
 */
exportsApp.post("/api/exports/:id/cancel", async (c) => {
  const pkg = await ownedPackage(c.env.DB, c.req.param("id"), c.get("userId"));
  if (pkg.cancelled_at) return c.json({ id: pkg.id, status: "cancelled" });
  if (pkg.status !== "queued" && pkg.status !== "running")
    throw new ApiError(409, `The package has already ${pkg.status}`);
  const time = now();
  const [updated] = await c.env.DB.batch([
    c.env.DB.prepare(
      "UPDATE export_packages SET status = 'failed', error = ?, cancelled_at = ?, updated_at = ? WHERE id = ? AND status IN ('queued','running') AND cancelled_at IS NULL",
    ).bind(CANCELLED_PACKAGE, time, time, pkg.id),
    c.env.DB.prepare(
      "UPDATE export_files SET status = 'failed', error = ? WHERE package_id = ? AND status IN ('queued','running') AND EXISTS (SELECT 1 FROM export_packages WHERE id = ? AND cancelled_at = ?)",
    ).bind(CANCELLED_FILE, pkg.id, pkg.id, time),
  ]);
  // The package settled between the read and the update.
  if (!updated.meta.changes) {
    const again = await ownedPackage(c.env.DB, pkg.id, c.get("userId"));
    if (!again.cancelled_at) throw new ApiError(409, `The package has already ${again.status}`);
  }
  await publishExport(c.env, pkg.id);
  return c.json({ id: pkg.id, status: "cancelled" });
});

/** Application ceiling bounds both streaming work and R2 subrequests. */
export const MAX_ARCHIVE_FILES = 4096;
/**
 * Every written file of a succeeded package as one store-only ZIP, streamed
 * from R2 one file at a time with the package paths unchanged (#160). For its
 * owner: the archive route and a connector's download link (#1287) call this.
 */
export async function ownerArchive(env: Env, userId: string, packageId: string, method: string) {
  const pkg = await ownedPackage(env.DB, packageId, userId);
  if (packageStatus(pkg) !== "succeeded") throw new ApiError(409, "Only a succeeded package can be downloaded as a ZIP");
  const expiry = await packageExpiry(env, pkg);
  if (expiry.expired) throw new ApiError(409, expiredMessage(expiry));
  return (await packageArchive(env, pkg))(method === "HEAD");
}
exportsApp.on(["GET", "HEAD"], "/api/exports/:id/archive", (c) =>
  ownerArchive(c.env, c.get("userId"), c.req.param("id"), c.req.method),
);

/**
 * A finished package as a ZIP: checks its stored rows, then answers a function
 * that sends it. With `digests`, each file has to be the upload they were read from.
 */
export async function packageArchive(env: Env, pkg: { id: string; kind: string; updated_at: string }, digests?: Digests) {
  const { results } = await env.DB.prepare(
    "SELECT path, r2_key, size_bytes, status FROM export_files WHERE package_id = ? ORDER BY path LIMIT ?",
  )
    .bind(pkg.id, MAX_ARCHIVE_FILES + 1)
    .all<{ path: string; r2_key: string; size_bytes: number | null; status: string }>();
  if (results.length > MAX_ARCHIVE_FILES)
    throw new ApiError(413, `A ZIP can contain at most ${MAX_ARCHIVE_FILES} files; download the files one by one.`);
  if (results.some(f => f.status !== "succeeded" || !Number.isSafeInteger(f.size_bytes) || f.size_bytes! < 0))
    throw new ApiError(409, "The package file manifest is incomplete; rebuild the package before downloading a ZIP.");
  const entries: ZipEntry[] = [];
  for (const f of results) {
    entries.push({
      name: f.path,
      size: f.size_bytes!,
      open: async () => {
        const object = await env.BUCKET.get(f.r2_key);
        if (!object) throw new Error(`${f.path} is no longer stored`);
        if (object.size !== f.size_bytes || (digests && object.version !== digests.get(f.path)?.version)) {
          await object.body.cancel();
          throw new Error(`${f.path} no longer matches the manifest size`);
        }
        return object.body;
      },
    });
  }
  let length: number;
  try {
    length = zipSize(entries);
  } catch (error) {
    if (error instanceof ZipTooLargeError) throw new ApiError(413, `${error.message}; download the files one by one.`);
    if (error instanceof ZipEntryNameError) throw new ApiError(422, `${error.message}; download the files one by one.`);
    throw error;
  }
  const headers = new Headers();
  headers.set("Content-Type", "application/zip");
  headers.set("Content-Length", String(length));
  headers.set("Content-Disposition", `attachment; filename="scenographist-${pkg.kind}-${pkg.id}.zip"`);
  headers.set("Cache-Control", "private, no-store");
  // The preflight validates persisted metadata/ownership, not R2 existence.
  // GET validates each object as it streams, with one GET per manifest file.
  return (headOnly = false) => {
    if (headOnly) return new Response(null, { headers });
    const modified = new Date(pkg.updated_at);
    // A fixed-length stream keeps Content-Length on the streamed response.
    const { readable, writable } = new FixedLengthStream(length);
    zipStream(entries, isNaN(modified.getTime()) ? new Date(0) : modified)
      .pipeTo(writable)
      .catch((error) => console.error(`Export ${pkg.id} ZIP failed:`, error));
    return new Response(readable, { headers });
  };
}

/** A package with the state of every file: what the Export dialog and the connector tool report. */
export async function packageView(env: Env, userId: string, packageId: string) {
  const pkg = await ownedPackage(env.DB, packageId, userId);
  const { results } = await env.DB.prepare(
    "SELECT path, writer, size_bytes, fidelity, status, error FROM export_files WHERE package_id = ? ORDER BY path",
  )
    .bind(pkg.id)
    .all<{ path: string; writer: string; size_bytes: number | null; fidelity: string; status: string; error: string | null }>();
  const frozen = await env.DB.prepare(`SELECT p.take_source, ${FROZEN} FROM export_packages p ${FROZEN_TAKE} WHERE p.id = ?`)
    .bind(pkg.id)
    .first<FrozenRow>();
  const expiry = await packageExpiry(env, pkg);
  const { summary: validation } = await packageValidation(env, pkg);
  return {
    id: pkg.id,
    sceneId: pkg.scene_id,
    kind: pkg.kind,
    options: requestedOptions(pkg.options),
    status: packageStatus(pkg),
    error: pkg.error,
    createdAt: pkg.created_at,
    updatedAt: pkg.updated_at,
    expiry,
    validation,
    source: frozen && frozenSource(frozen),
    files: results.map((f) => ({
      path: f.path,
      writer: f.writer,
      sizeBytes: f.size_bytes,
      fidelity: f.fidelity,
      status: pkg.cancelled_at && f.status === "failed" && f.error === CANCELLED_FILE ? "cancelled" : f.status,
      error: f.error,
      url: f.status === "succeeded" && !expiry.expired ? `/api/exports/${pkg.id}/files/${f.path}` : null,
    })),
  };
}
exportsApp.get("/api/exports/:id", async (c) => c.json(await packageView(c.env, c.get("userId"), c.req.param("id"))));

exportsApp.get("/api/exports/:id/files/*", async (c) => {
  const pkg = await ownedPackage(c.env.DB, c.req.param("id"), c.get("userId"));
  const path = decodeURIComponent(
    new URL(c.req.url).pathname.replace(/^\/api\/exports\/[^/]+\/files\//, ""),
  );
  const file = await c.env.DB.prepare(
    "SELECT r2_key, status, error FROM export_files WHERE package_id = ? AND path = ?",
  )
    .bind(pkg.id, path)
    .first<{ r2_key: string; status: string; error: string | null }>();
  // Still 404 in every case (#140): the message says which file of which
  // package, and why, so a copied link reopened later explains itself.
  const of = `${path} in package ${pkg.id}`;
  if (!file) throw notFound(`File not found: package ${pkg.id} has no file ${path}.`);
  if (file.status !== "succeeded")
    throw notFound(
      file.status === "failed"
        ? pkg.cancelled_at && file.error === CANCELLED_FILE
          ? `File not found: ${of} was cancelled before it was written.`
          : `File not found: ${of} could not be written${file.error ? ` (${file.error})` : ""}. Export again.`
        : `File not found: ${of} is not written yet. Reload the package and try again.`,
    );
  const expiry = await packageExpiry(c.env, pkg);
  if (expiry.expired) throw notFound(`File not found: ${of}. ${expiredMessage(expiry)}`);
  const object = await c.env.BUCKET.get(file.r2_key);
  if (!object)
    throw notFound(`File not found: ${of} was written, but the stored file is no longer available; the download link has expired. Export again.`);
  const headers = new Headers();
  headers.set("Content-Type", contentType(path));
  headers.set("Content-Disposition", `attachment; filename="${path.split("/").pop()}"`);
  headers.set("Cache-Control", "private, max-age=0");
  return new Response(object.body, { headers });
});

export default exportsApp;
