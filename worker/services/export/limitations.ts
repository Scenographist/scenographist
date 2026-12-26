/**
 * What a package leaves out or approximates, saved once when its last file is
 * written (#559). A receipt repeats this instead of working it out again: a
 * later release could word or count the limits differently, and would then
 * state something the release that wrote the files never did.
 */
import { z } from "zod";
import type { Env } from "../../env";
import type { Scene } from "../../../shared/scene";
import { servingApiBuild } from "../../lib/release";
import { loadExtras, planPackage } from "./manifest";
import { exportScene, optionWarnings } from "./options";
import { parseTakeSource, type PackKind } from "./registry";

export const packageLimitationsSchema = z.object({ release: z.string().nullable(), limitations: z.array(z.string().max(2000)) }).strict();
export const limitationsKey = (prefix: string) => `${prefix}limitations.json`;

interface Row { id: string; user_id: string; scene_id: string; kind: string; options: string; snapshot: string; r2_prefix: string; take_source?: string | null }

/** Only a package made from a take can have a receipt. A failure here never fails the package: its receipt is refused instead. */
export async function saveLimitations(env: Env, packageId: string) {
  try {
    const pkg = await env.DB.prepare("SELECT * FROM export_packages WHERE id = ? AND take_source IS NOT NULL AND cancelled_at IS NULL").bind(packageId).first<Row>();
    if (!pkg || await env.BUCKET.head(limitationsKey(pkg.r2_prefix))) return;
    const options = JSON.parse(pkg.options) as Record<string, unknown>, original = JSON.parse(pkg.snapshot) as Scene, kind = pkg.kind as PackKind;
    const scene = exportScene(original, options);
    const extras = await loadExtras({ env, userId: pkg.user_id, sceneId: pkg.scene_id, options, scene, take: parseTakeSource(pkg.take_source) }, kind);
    const value = packageLimitationsSchema.parse({
      release: servingApiBuild(env) || null,
      limitations: [...planPackage(scene, kind, extras, options).warnings, ...optionWarnings(kind, options, original, scene)],
    });
    await env.BUCKET.put(limitationsKey(pkg.r2_prefix), JSON.stringify(value), { onlyIf: { etagDoesNotMatch: "*" }, httpMetadata: { contentType: "application/json" } });
  } catch (error) {
    console.error(`Export ${packageId}: could not save its limitations:`, error);
  }
}

/**
 * A cancel can land while a package is being settled, after saveLimitations has
 * read it as not cancelled. Nothing is stored for a package after its cancel
 * (#576), and a cancelled package never has a receipt to read this file, so the
 * file goes again. A failure leaves it; nothing lists or reads it.
 */
export async function discardLimitationsIfCancelled(env: Env, packageId: string) {
  try {
    const pkg = await env.DB.prepare("SELECT r2_prefix FROM export_packages WHERE id = ? AND cancelled_at IS NOT NULL").bind(packageId).first<{ r2_prefix: string }>();
    if (pkg) await env.BUCKET.delete(limitationsKey(pkg.r2_prefix));
  } catch (error) {
    console.error(`Export ${packageId}: could not remove the limitations of a cancelled package:`, error);
  }
}
