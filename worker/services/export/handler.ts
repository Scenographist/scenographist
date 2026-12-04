/**
 * Export case of the queue consumer (#20). One message writes one file to R2
 * under users/{userId}/exports/{packageId}/; a final message settles the
 * package. Failures update export_files and export_packages only, never
 * generation_jobs, and no provider secret or model is used.
 */
import type { Env } from "../../env";
import type { Scene } from "../../../shared/scene";
import "./contributors";
import { contributor } from "./registry";
import { recomputeStage } from "../stage";

export type ExportMessage =
  | { kind: "export"; packageId: string; fileId: string }
  | { kind: "export"; packageId: string; final: true };

interface PackageRow {
  id: string;
  user_id: string;
  scene_id: string;
  options: string;
  snapshot: string;
  status: string;
}
interface FileRow {
  id: string;
  path: string;
  writer: string;
  r2_key: string;
  status: string;
}

const now = () => new Date().toISOString();

/** Process one export message. Returns "retry" when the final message is early. */
export async function handleExportMessage(
  body: ExportMessage,
  env: Env,
): Promise<"done" | "retry"> {
  const pkg = await env.DB.prepare("SELECT * FROM export_packages WHERE id = ?")
    .bind(body.packageId)
    .first<PackageRow>();
  if (!pkg) return "done"; // package deleted with its scene
  if ("final" in body) return (await settlePackage(env, pkg.id)) ? "done" : "retry";

  const file = await env.DB.prepare("SELECT * FROM export_files WHERE id = ? AND package_id = ?")
    .bind(body.fileId, pkg.id)
    .first<FileRow>();
  if (!file || file.status === "succeeded") return "done"; // duplicate delivery
  await env.DB.batch([
    env.DB.prepare("UPDATE export_files SET status = 'running', error = NULL WHERE id = ?").bind(file.id),
    env.DB.prepare(
      "UPDATE export_packages SET status = 'running', updated_at = ? WHERE id = ? AND status = 'queued'",
    ).bind(now(), pkg.id),
  ]);
  try {
    const writer = contributor(file.writer);
    if (!writer) throw new Error(`No writer is registered for ${file.path}`);
    const scene = JSON.parse(pkg.snapshot) as Scene;
    const ctx = {
      env,
      userId: pkg.user_id,
      sceneId: pkg.scene_id,
      options: JSON.parse(pkg.options) as Record<string, unknown>,
      scene,
    };
    const extra = writer.load ? await writer.load(ctx) : undefined;
    const output = await writer.write(file.path, scene, extra, ctx);
    const bytes = typeof output === "string" ? new TextEncoder().encode(output) : output;
    await env.BUCKET.put(file.r2_key, bytes, {
      httpMetadata: { contentType: contentType(file.path) },
    });
    await env.DB.prepare(
      "UPDATE export_files SET status = 'succeeded', size_bytes = ?, error = NULL WHERE id = ?",
    )
      .bind(bytes.byteLength, file.id)
      .run();
  } catch (error) {
    // Writers are deterministic, so a failure is recorded at once, not retried.
    const message = error instanceof Error ? error.message : "The writer failed";
    console.error(`Export ${pkg.id} failed writing ${file.path}:`, error);
    await env.DB.prepare("UPDATE export_files SET status = 'failed', error = ? WHERE id = ?")
      .bind(`Could not write ${file.path}: ${message}`, file.id)
      .run();
  }
  await settlePackage(env, pkg.id);
  return "done";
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
  await env.DB.prepare(
    "UPDATE export_packages SET status = ?, error = ?, updated_at = ? WHERE id = ? AND status IN ('queued','running')",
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
  if (!failed.length) await markHandedOff(env, packageId);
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
