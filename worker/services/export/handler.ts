/**
 * Export case of the queue consumer (#20). One message writes one file to R2
 * under users/{userId}/exports/{packageId}/; a final message settles the
 * package. A writer failure is permanent and recorded at once; a storage fault
 * is retried within STORAGE_RETRY first. Failures update export_files and export_packages only, never
 * generation_jobs, and no provider secret or model is used. An object stored for
 * a file that ended failed meanwhile is taken back out through a durable
 * cleanup record (#489, cleanup.ts).
 */
import { publishExport } from "../feed";
import type { Env } from "../../env";
import type { Scene } from "../../../shared/scene";
import "./contributors";
import "./package-info";
import { contributor, parseTakeSource, type PackKind } from "./registry";
import { recomputeStage } from "../stage";
import { packageDependencies } from "../../../shared/export/portable-handoff";
import { exportScene } from "./options";
import { discardObject, failUnconfirmedStorage } from "./cleanup";
import { servingApiBuild } from "../../lib/release";
import { discardLimitationsIfCancelled, saveLimitations } from "./limitations";

export type ExportMessage =
  | { kind: "export"; packageId: string; fileId: string }
  | { kind: "export"; packageId: string; final: true };

interface PackageRow {
  id: string;
  user_id: string;
  scene_id: string;
  kind: string;
  options: string;
  snapshot: string;
  status: string;
  cancelled_at?: string | null;
  take_source?: string | null;
  created_at: string;
}
interface FileRow {
  id: string;
  path: string;
  writer: string;
  r2_key: string;
  status: string;
}

const now = () => new Date().toISOString();

/** The release that wrote an object, kept on it so a receipt can say so (#559). */
export const WRITER_RELEASE = "writer-release";
const writerRelease = (env: Env) => {
  const release = servingApiBuild(env);
  return release ? { customMetadata: { [WRITER_RELEASE]: release } } : {};
};

/**
 * Bound on storing one file (#471): attempts in one delivery, and the pause
 * before attempt n+1 (delayMs × n). Tests set delayMs to 0.
 */
export const STORAGE_RETRY = { attempts: 3, delayMs: 250 };

/** Process one export message. Returns "retry" when the final message is early. */
export async function handleExportMessage(
  body: ExportMessage,
  env: Env,
): Promise<"done" | "retry"> {
  const pkg = await env.DB.prepare("SELECT * FROM export_packages WHERE id = ?")
    .bind(body.packageId)
    .first<PackageRow>();
  if (!pkg) return "done"; // package deleted with its scene
  if (pkg.cancelled_at) {
    // Cancelled by its owner (#160): write nothing more. A redelivery still
    // takes out an object an earlier delivery stored and could not delete, or
    // stopped before deleting (#489); a file written before the cancel is kept.
    if (!("final" in body)) {
      const left = await env.DB.prepare("SELECT * FROM export_files WHERE id = ? AND package_id = ?")
        .bind(body.fileId, pkg.id)
        .first<FileRow>();
      if (left?.status === "failed") await discardObject(env, pkg.id, left, false);
    }
    return "done";
  }
  if ("final" in body) return (await settlePackage(env, pkg.id)) ? "done" : "retry";

  const file = await env.DB.prepare("SELECT * FROM export_files WHERE id = ? AND package_id = ?")
    .bind(body.fileId, pkg.id)
    .first<FileRow>();
  // A failed file keeps no object, whichever delivery stored one (#489).
  if (file?.status === "failed") await discardObject(env, pkg.id, file, false);
  if (!file || file.status === "succeeded" || file.status === "failed") return "done";
  const [started, first] = await env.DB.batch([
    // Not once the package is cancelled, even if that happened since the read above.
    env.DB.prepare(
      "UPDATE export_files SET status = 'running', error = NULL WHERE id = ? AND status IN ('queued','running') AND EXISTS (SELECT 1 FROM export_packages WHERE id = ? AND cancelled_at IS NULL AND status IN ('queued','running'))",
    ).bind(file.id, pkg.id),
    env.DB.prepare(
      "UPDATE export_packages SET status = 'running', updated_at = ? WHERE id = ? AND status = 'queued' AND cancelled_at IS NULL",
    ).bind(now(), pkg.id),
  ]);
  if (!started.meta.changes) return "done";
  if (first.meta.changes) await publishExport(env, pkg.id);
  const fail = (cause: string) =>
    env.DB.prepare("UPDATE export_files SET status = 'failed', error = ? WHERE id = ? AND status = 'running'")
      .bind(cause, file.id)
      .run();
  let bytes: Uint8Array | ArrayBuffer | undefined;
  try {
    const writer = contributor(file.writer);
    if (!writer) throw new Error(`No writer is registered for ${file.path}`);
    const options = JSON.parse(pkg.options) as Record<string, unknown>;
    // The package options (#160) apply to the frozen snapshot as they did at plan time.
    const original = JSON.parse(pkg.snapshot) as Scene, scene = exportScene(original, options);
    const ctx = {
      env,
      userId: pkg.user_id,
      sceneId: pkg.scene_id,
      options,
      scene,
      // Every file of the package states the take as it was captured (#488).
      take: parseTakeSource(pkg.take_source),
      day: pkg.created_at.slice(0, 10),
      kind: pkg.kind as PackKind,
      original,
    };
    const extra = writer.load ? await writer.load(ctx) : undefined;
    const output = await writer.write(file.path, scene, extra, ctx);
    const written = typeof output === "string" ? new TextEncoder().encode(output) : output;
    await requireDependencies(env, pkg.id, file.path, written);
    bytes = written;
  } catch (error) {
    // Writers are deterministic, so a failure is recorded at once, not retried.
    const message = error instanceof Error ? error.message : "The writer failed";
    console.error(`Export ${pkg.id} failed writing ${file.path}:`, error);
    await fail(`Could not write ${file.path}: ${message}`);
  }
  if (bytes !== undefined) {
    if (await cancelled(env, pkg.id)) return "done";
    let saved: { size: number } | null = null, fault: unknown;
    // A storage fault is temporary until it has outlasted the bound (#471).
    for (let attempt = 1; attempt <= STORAGE_RETRY.attempts && !saved; attempt++) {
      if (attempt > 1) {
        if (STORAGE_RETRY.delayMs)
          await new Promise((resolve) => setTimeout(resolve, STORAGE_RETRY.delayMs * (attempt - 1)));
        if (await cancelled(env, pkg.id)) break;
      }
      try {
        const stored = await env.BUCKET.put(file.r2_key, bytes, {
          httpMetadata: { contentType: contentType(file.path) },
          ...writerRelease(env),
          // Duplicate deliveries, recovery after a lost acknowledgement and a
          // retry after a put whose answer was lost all reuse the first
          // complete object, including its actual stored length.
          onlyIf: { etagDoesNotMatch: "*" },
        });
        saved = stored ?? await env.BUCKET.head(file.r2_key);
        if (!saved) fault = new Error("the stored output disappeared");
      } catch (error) {
        fault = error;
        console.error(`Export ${pkg.id} storage attempt ${attempt} of ${STORAGE_RETRY.attempts} failed for ${file.path}:`, error);
      }
    }
    if (!saved) {
      // A PUT can succeed even when its reply and the following retries are
      // lost. A separate bounded read can still recover that first object.
      const cause = `Could not store ${file.path}: storage was unavailable after ${STORAGE_RETRY.attempts} attempts (${fault instanceof Error ? fault.message : "unknown storage error"})`;
      const observed = await env.BUCKET.head(file.r2_key).catch(() => undefined);
      if (observed === undefined) await failUnconfirmedStorage(env, pkg.id, file.id, cause);
      else if (observed === null) await fail(cause);
      else saved = observed;
    }
    if (saved) {
      const done = await env.DB.prepare(
        "UPDATE export_files SET status = 'succeeded', size_bytes = ?, error = NULL WHERE id = ? AND status = 'running'",
      )
        .bind(saved.size, file.id)
        .run();
      // Cancelled while the object was being stored: take it back out.
      if (!done.meta.changes) {
        // Losing to another successful delivery is not cancellation: deleting
        // here would remove that delivery's manifest file.
        const current = await env.DB.prepare("SELECT status, error FROM export_files WHERE id = ?")
          .bind(file.id).first<{ status: string; error: string | null }>();
        // The package was deleted while this was being stored (#1098). No row is left to record a clean-up on.
        if (!current) await env.BUCKET.delete(file.r2_key);
        // Recovery may also have given the file up while this late delivery
        // was writing it, or a duplicate delivery may have failed it: the
        // package is settled without it. Whatever the cause, a failed file
        // keeps no object. The intent is recorded before the delete, so a
        // failed delete or a stopped consumer is finished later.
        if (current?.status === "failed") await discardObject(env, pkg.id, file, true);
        return "done";
      }
    }
  }
  await settlePackage(env, pkg.id);
  return "done";
}

/**
 * A file that needs another one is kept only when the package holds that one
 * too (#560). Every file of a package has to be written before it reads as
 * finished, so being on its list is enough.
 */
async function requireDependencies(env: Env, packageId: string, path: string, bytes: Uint8Array) {
  const needed = packageDependencies(path, bytes);
  if (!needed.length) return;
  const { results } = await env.DB.prepare("SELECT path FROM export_files WHERE package_id = ?").bind(packageId).all<{ path: string }>();
  const listed = new Set(results.map((row) => row.path)), absent = needed.filter((name) => !listed.has(name)).sort();
  if (absent.length)
    throw new Error(`it needs ${absent.slice(0, 3).join(", ")}${absent.length > 3 ? ` and ${absent.length - 3} more` : ""}, which ${absent.length > 1 ? "are" : "is"} not in this package`);
}

/** Error text on a cancelled package and on each file it left unwritten (#160). */
export const CANCELLED_PACKAGE = "Cancelled by its owner. Files written before cancelling are still available.";
export const CANCELLED_FILE = "Cancelled before it was written.";
/** Error text on a file that recovery gave up on (#470). */
export const LOST_FILE =
  "Lost before it was written: the queue did not finish this file within the recovery budget. Export again.";
export const UNDISPATCHED_FILE =
  "Lost before it was written: the file could not be sent to the queue within the recovery budget. Export again.";

async function cancelled(env: Env, packageId: string) {
  const row = await env.DB.prepare("SELECT cancelled_at FROM export_packages WHERE id = ?")
    .bind(packageId)
    .first<{ cancelled_at: string | null }>();
  return !!row?.cancelled_at;
}

/** Mark the package succeeded or failed once every file has finished. */
export async function settlePackage(env: Env, packageId: string): Promise<boolean> {
  const { results } = await env.DB.prepare(
    "SELECT path, status, error FROM export_files WHERE package_id = ?",
  )
    .bind(packageId)
    .all<{ path: string; status: string; error: string | null }>();
  if (results.some((f) => f.status === "queued" || f.status === "running")) return false;
  const failed = results.filter((f) => f.status === "failed");
  // Before the package reads as finished, so a receipt asked for at once finds them.
  if (!failed.length) await saveLimitations(env, packageId);
  const settled = await env.DB.prepare(
    "UPDATE export_packages SET status = ?, error = ?, updated_at = ? WHERE id = ? AND status IN ('queued','running') AND cancelled_at IS NULL",
  )
    .bind(
      failed.length ? "failed" : "succeeded",
      failed.length
        ? `${failed.length} of ${results.length} files could not be written. ${failed.map((f) => f.error).join(" ")}`
        : null,
      now(),
      packageId,
    )
    .run();
  // Cancelled in the moment between its last file and this update: the limitations just saved go again.
  if (!failed.length && !settled.meta.changes) await discardLimitationsIfCancelled(env, packageId);
  if (!failed.length) await markHandedOff(env, packageId);
  if (settled.meta.changes) await publishExport(env, packageId);
  return true;
}

/** A succeeded package moves its scene to the Handed off stage (#13). */
export async function markHandedOff(env: Env, packageId: string) {
  const pkg = await env.DB.prepare("SELECT scene_id, user_id FROM export_packages WHERE id = ? AND status = 'succeeded'")
    .bind(packageId)
    .first<{ scene_id: string; user_id: string }>();
  if (pkg) await recomputeStage(env, pkg.scene_id, pkg.user_id);
}

export function contentType(path: string) {
  const ext = path.split(".").pop()?.toLowerCase();
  return (
    {
      glb: "model/gltf-binary",
      usda: "text/plain; charset=utf-8",
      ifc: "application/x-step",
      dxf: "image/vnd.dxf",
      csv: "text/csv; charset=utf-8",
      json: "application/json",
      pdf: "application/pdf",
    } as Record<string, string>
  )[ext ?? ""] ?? "application/octet-stream";
}
