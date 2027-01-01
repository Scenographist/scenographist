/**
 * Writes package-info.json (#543) into every pack stamped with the profile. A
 * package planned before the stamp keeps its files. It is planned again from
 * the frozen snapshot, so it lists the files and limits the package was given.
 */
import { canonicalJson, sha256Hex } from "../../../shared/export/take-publication";
import { packageInfo, PACKAGE_INFO_PATH, PACKAGE_INFO_WRITER } from "../../../shared/export/package-info";
import { servingApiBuild } from "../../lib/release";
import { fidelityOf } from "./geometry";
import { loadExtras, planPackage } from "./manifest";
import { exportScene, optionWarnings } from "./options";
import { fileStem } from "./paths";
import { registerFileContributor, type ExportContext } from "./registry";

/** Writer stamps kept in a package's stored options, never shown as something the person chose. */
export const WRITER_PROFILES = { engineWriterProfile: "engine", ifcWriterProfile: "ifc", openingWriterProfile: "openings", timingWriterProfile: "timing", shotListWriterProfile: "shotList", packageInfoProfile: "packageInfo" } as const;
export function splitOptions(stored: Record<string, unknown>) {
  const settings: Record<string, unknown> = {}, profiles: Record<string, number> = {};
  for (const [key, value] of Object.entries(stored)) {
    const name = (WRITER_PROFILES as Record<string, string>)[key];
    if (!name) settings[key] = value;
    else if (typeof value === "number") profiles[name] = value;
  }
  return { settings, profiles };
}

async function write(ctx: ExportContext) {
  const { kind, original, options = {} } = ctx;
  if (!kind || !original) throw new Error("The package's kind and snapshot are needed to describe it");
  const scene = exportScene(original, options), extras = await loadExtras({ ...ctx, scene }, kind);
  const plan = planPackage(scene, kind, extras, options);
  const { settings: { takeId, ...settings }, profiles } = splitOptions(options);
  const take = typeof takeId !== "string" ? null
    : ctx.take?.id === takeId ? { id: takeId, number: ctx.take.number, name: ctx.take.name } : { id: takeId, number: null, name: null };
  const meshes = plan.files.filter((f) => /^(models|engine\/lods)\//.test(f.path)).map((f) => f.path);
  return JSON.stringify(packageInfo({
    kind, sceneId: ctx.sceneId, take, snapshotSha256: await sha256Hex(canonicalJson(original)),
    release: servingApiBuild(ctx.env) || null, profiles, settings, scene, files: plan.files,
    meshPaths: (id) => { const stem = fileStem(id); return meshes.filter((p) => p.replace(/^engine\/lods\/(.*)_lod\d+\.glb$|^models\/(.*)\.\w+$/, "$1$2") === stem); },
    limitations: [...plan.warnings, ...optionWarnings(kind, options, original, scene)],
  }), null, 2) + "\n";
}

registerFileContributor({
  id: PACKAGE_INFO_WRITER,
  packs: ["previs", "stage", "engine", "bim"],
  load: async (ctx) => ctx.options?.packageInfoProfile === 1,
  // An estimate: the stored size replaces it once the file is written.
  plan: (scene, on) => (on ? [{ path: PACKAGE_INFO_PATH, writer: PACKAGE_INFO_WRITER, estimatedBytes: 6000 + 500 * scene.objects.length, fidelity: fidelityOf(scene.objects) }] : []),
  write: (_path, _scene, _extra, ctx) => write(ctx),
});
