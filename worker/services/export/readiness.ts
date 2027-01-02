/**
 * Package readiness (#140): a read-only view of one export package, built
 * from what was frozen when it was created (the scene snapshot, the options
 * and the export_files manifest) plus whether each written object is still in
 * R2. Nothing is written and no file is regenerated.
 *
 * Counts come from the manifest rows, so they match GET /api/exports/:id.
 * A generated or provider mesh is always a visual proxy: the planner marks
 * those writers visual_only, and this view never upgrades one.
 */
import type { Scene } from "../../../shared/scene";
import { displayUnitsFor } from "../../../shared/units";
import { fileUnits } from "../../../shared/export/file-units";
import { drawnObjects } from "./geometry";
import type { ValidationSummary } from "./validation";
import { expiredMessage, type PackageExpiry } from "./lifetime";
import { EXPORT_TARGETS } from "./targets";

/** Writers whose output is a copied or generated mesh (manifest.ts MESH_WRITERS). */
const MESH_WRITERS = new Set([
  "models",
  "models-fbx",
  "models-usdz",
  "engine-lods",
]);

export type ReadinessFileState =
  | "ready"
  | "expired"
  | "failed"
  | "cancelled"
  | "pending";

export interface ReadinessInput {
  pkg: {
    id: string;
    scene_id: string;
    kind: string;
    options: Record<string, unknown>;
    /** The status the API reports, with 'cancelled' already applied. */
    status: string;
    error: string | null;
    created_at: string;
    /** Its date and whether it has passed (#1098). */
    expiry?: PackageExpiry;
    /** What a separate checker reported (#1099). This report is the app's own and never counts as one. */
    validation?: ValidationSummary;
  };
  /** The frozen snapshot stored on the package. */
  scene: Scene;
  /**
   * The take as the package captured it (#488) when options.takeId is set,
   * with `available: false` once the row is deleted. For a package stored
   * before the record: the take row, or null when it has been deleted.
   */
  take?: {
    id: string;
    number: number;
    name: string;
    scene_revision: number;
    available?: boolean;
  } | null;
  files: {
    path: string;
    writer: string;
    fidelity: string;
    status: string;
    error: string | null;
    size_bytes: number | null;
  }[];
  /** Paths of succeeded files whose R2 object still exists. */
  stored: Set<string>;
  /** Paths the cancel route marked; the caller decides from the error text. */
  cancelled: Set<string>;
  /** Warnings re-planned from the frozen snapshot and options. */
  assumptions: string[];
}

export function packageReadiness(input: ReadinessInput) {
  const { pkg, scene, files } = input;
  const display = displayUnitsFor(scene);
  const unitsOf = (writer: string, path: string) => fileUnits(writer, path, display);
  const rows = files.map((f) => {
    const fidelity =
      MESH_WRITERS.has(f.writer) || f.fidelity !== "exact"
        ? "visual_only"
        : "exact";
    let state: ReadinessFileState;
    if (f.status === "succeeded")
      state = input.stored.has(f.path) ? "ready" : "expired";
    else if (f.status === "failed")
      state = input.cancelled.has(f.path) ? "cancelled" : "failed";
    else state = "pending";
    const detail =
      state === "expired"
        ? "Written, but the stored file is no longer available; the download link has expired. Export again."
        : state === "failed" || state === "cancelled"
          ? f.error
          : null;
    return {
      path: f.path,
      writer: f.writer,
      fidelity,
      units: unitsOf(f.writer, f.path),
      state,
      detail,
      sizeBytes: f.size_bytes,
    };
  });
  const count = (state: ReadinessFileState) =>
    rows.filter((r) => r.state === state).length;
  const drawn = drawnObjects(scene);
  const proxies = drawn
    .filter((o) => o.provenance !== "exact" || o.asset)
    .map((o) => ({
      id: o.id,
      name: o.name,
      reason: o.asset
        ? "generated mesh: visual proxy, never exact"
        : `provenance ${o.provenance}: visual proxy`,
    }));
  const takeId =
    typeof pkg.options.takeId === "string" ? pkg.options.takeId : null;
  const writers = new Set(files.map((f) => f.writer));
  const blockers: string[] = [];
  const status = pkg.status;
  if (status === "queued" || status === "running")
    blockers.push("The package is still being written.");
  if (status === "failed") blockers.push(pkg.error ?? "The package failed.");
  if (status === "cancelled")
    blockers.push("The package was cancelled before every file was written.");
  if (count("failed"))
    blockers.push(
      `${count("failed")} ${count("failed") === 1 ? "file" : "files"} failed to write.`,
    );
  if (pkg.expiry?.expired) blockers.push(expiredMessage(pkg.expiry));
  else if (count("expired"))
    blockers.push(
      `${count("expired")} written ${count("expired") === 1 ? "file is" : "files are"} no longer stored (link expired).`,
    );
  if (takeId && (input.take === null || input.take?.available === false))
    blockers.push(
      "The source take has been deleted; the frozen snapshot is still the source.",
    );
  return {
    id: pkg.id,
    kind: pkg.kind,
    status,
    ready: status === "succeeded" && rows.every((r) => r.state === "ready"),
    blockers,
    createdAt: pkg.created_at,
    expiry: pkg.expiry ?? { at: null, expired: false, held: false },
    validation: pkg.validation ?? null,
    source: {
      sceneId: pkg.scene_id,
      sceneTitle: scene.title,
      revision: scene.revision,
      take: takeId
        ? input.take
          ? {
              id: takeId,
              number: input.take.number,
              name: input.take.name,
              revision: input.take.scene_revision,
              available: input.take.available !== false,
            }
          : {
              id: takeId,
              number: null,
              name: null,
              revision: scene.revision,
              available: false,
            }
        : null,
    },
    destination: {
      pack: pkg.kind,
      target:
        typeof pkg.options.target === "string" ? pkg.options.target : null,
      formats: EXPORT_TARGETS.filter(
        (t) => t.pack === pkg.kind && t.writers?.some((w) => writers.has(w)),
      ).map((t) => t.label),
      options: Object.fromEntries(
        Object.entries(pkg.options).filter(
          ([k]) => k !== "takeId" && k !== "target",
        ),
      ),
    },
    units: { scene: "metres, Y up", display },
    counts: {
      files: rows.length,
      exact: rows.filter((r) => r.fidelity === "exact").length,
      visualOnly: rows.filter((r) => r.fidelity === "visual_only").length,
      ready: count("ready"),
      expired: count("expired"),
      failed: count("failed"),
      cancelled: count("cancelled"),
      pending: count("pending"),
    },
    objects: {
      drawn: drawn.length,
      exact: drawn.length - proxies.length,
      proxies,
    },
    assumptions: input.assumptions,
    files: rows,
  };
}
export type PackageReadiness = ReturnType<typeof packageReadiness>;
