/**
 * Package readiness (#140): GET /api/exports/:id/readiness. Read only: the
 * frozen snapshot, options and file manifest of one package, whether each
 * written file is still stored, and the assumptions re-planned from that
 * snapshot. Owner only (404 otherwise), like every other package route.
 */
import { Hono } from "hono";
import type { AppEnv } from "../env";
import type { Scene } from "../../shared/scene";
import { notFound } from "../lib/errors";
import { loadExtras, planPackage } from "../services/export/manifest";
import { exportScene, optionWarnings } from "../services/export/options";
import { requestedOptions } from "./exports";
import { CANCELLED_FILE } from "../services/export/handler";
import { packageReadiness } from "../services/export/readiness";
import { packageExpiry } from "../services/export/lifetime";
import { packageValidation } from "../services/export/validation";
import type { PackageRow as StoredPackage } from "../services/export/receipts";
import { parseTakeSource, type PackKind } from "../services/export/registry";

type PackageRow = StoredPackage & {
  error: string | null;
  created_at: string;
};
type FileRow = {
  path: string;
  writer: string;
  fidelity: string;
  status: string;
  error: string | null;
  size_bytes: number | null;
  r2_key: string;
};

const app = new Hono<AppEnv>();

app.get("/api/exports/:id/readiness", async (c) => {
  const userId = c.get("userId");
  const pkg = await c.env.DB.prepare(
    "SELECT * FROM export_packages WHERE id = ? AND user_id = ?",
  )
    .bind(c.req.param("id"), userId)
    .first<PackageRow>();
  if (!pkg) throw notFound("Package not found");
  const { results: files } = await c.env.DB.prepare(
    "SELECT path, writer, fidelity, status, error, size_bytes, r2_key FROM export_files WHERE package_id = ? ORDER BY path",
  )
    .bind(pkg.id)
    .all<FileRow>();
  const options = JSON.parse(pkg.options) as Record<string, unknown>;
  const scene = JSON.parse(pkg.snapshot) as Scene;
  const takeId = typeof options.takeId === "string" ? options.takeId : null;
  // The take as the package captured it (#488), so this view names what the
  // files name. The row is still read, to say whether the take exists and for
  // packages stored before the record.
  const captured = parseTakeSource(pkg.take_source);
  const row = takeId
    ? await c.env.DB.prepare(
        "SELECT id, number, name, scene_revision FROM takes WHERE id = ? AND user_id = ?",
      )
        .bind(takeId, userId)
        .first<{
          id: string;
          number: number;
          name: string;
          scene_revision: number;
        }>()
    : undefined;
  const take =
    captured?.id === takeId && takeId
      ? { id: captured.id, number: captured.number, name: captured.name, scene_revision: captured.revision, available: !!row }
      : row;
  const stored = new Set<string>(), expiry = await packageExpiry(c.env, pkg);
  for (const f of files)
    if (!expiry.expired && f.status === "succeeded" && (await c.env.BUCKET.head(f.r2_key)))
      stored.add(f.path);
  const cancelled = new Set(
    pkg.cancelled_at
      ? files
          .filter((f) => f.status === "failed" && f.error === CANCELLED_FILE)
          .map((f) => f.path)
      : [],
  );
  // Assumptions as the writers saw them: the frozen snapshot with the package options.
  const kind = pkg.kind as PackKind;
  const exported = exportScene(scene, options);
  const extras = await loadExtras(
    { env: c.env, userId, sceneId: pkg.scene_id, options, scene: exported, take: captured },
    kind,
  );
  const assumptions = [
    ...planPackage(exported, kind, extras, options).warnings,
    ...optionWarnings(kind, options, scene, exported),
  ];
  return c.json(
    packageReadiness({
      pkg: {
        ...pkg,
        expiry,
        validation: (await packageValidation(c.env, pkg)).summary,
        options: requestedOptions(pkg.options),
        status: pkg.cancelled_at ? "cancelled" : pkg.status,
      },
      scene,
      take: take ?? (takeId ? null : undefined),
      files,
      stored,
      cancelled,
      assumptions,
    }),
  );
});

export default app;
