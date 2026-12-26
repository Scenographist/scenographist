/** Client mirror of the export API (#20); see worker/routes/exports.ts. */
import type { Scene } from "@shared/scene";

export type PackKind = "previs" | "stage" | "engine" | "bim";
export type Fidelity = "exact" | "visual_only";
export type TargetStatus = "Built in" | "Add-on" | "Soon" | "Desktop only";
export interface PlannedFile {
  path: string;
  writer: string;
  estimatedBytes: number;
  fidelity: Fidelity;
}
export interface ExportTarget {
  id: string;
  pack: PackKind;
  label: string;
  status: TargetStatus;
  reason?: string;
  /** What this package does with the target (#842); worker/services/export/target-status.ts. */
  inPackage?: { state: "included" | "omitted" | "optional" | "unavailable"; paths: string[]; reason: string | null };
}
export interface PackagePlan {
  kind: PackKind;
  files: PlannedFile[];
  warnings: string[];
  targets: ExportTarget[];
  /** Nothing in the scene that this pack can carry is left out. */
  complete?: boolean;
  totalBytes: number;
}
/** What a package was frozen from, as the server recorded it. */
export interface PackageSource {
  revision: number;
  bounds: Scene["bounds"];
  units: "metric" | "imperial";
  take: { id: string; number: number | null; name: string | null; revision: number; available: boolean; /** False when the package itself did not record its take. */ recorded?: boolean } | null;
}
/** When a package expires (#1098); worker/services/export/lifetime.ts. */
export interface PackageExpiry { at: string | null; expired: boolean; held: boolean }
/** What a separate checker's results add up to (#1099); worker/services/export/validation.ts. */
export interface ValidationSummary { state: "validated" | "failed" | "partial" | "not-yet"; required: number; passed: number; tools: string[] }
export interface PackageStatus {
  id: string;
  /** Absent from an older Worker. */
  validation?: ValidationSummary;
  /** Absent from an older Worker. */
  expiry?: PackageExpiry;
  /** Absent from an older Worker. */
  source?: PackageSource | null;
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  error: string | null;
  files: (Omit<PlannedFile, "estimatedBytes"> & {
    sizeBytes: number | null;
    status: string;
    error: string | null;
    url: string | null;
  })[];
}
/**
 * Per-pack options (#160), mirroring packOptionFields in
 * worker/services/export/options.ts. An unset option keeps today's package.
 */
export interface PackOptions {
  blockout?: "boxes" | "omit";
  visualOnly?: "proxies" | "omit";
  textureSize?: 512 | 1024 | 2048 | 4096;
  lods?: "lod0" | "lod0-2";
  collision?: boolean;
  planScale?: 20 | 25 | 50 | 100 | 200;
  paper?: "A4" | "A3" | "A2" | "A1" | "A0";
  mvrHierarchy?: "nested" | "flat";
  /** No control sets these two: they come from an earlier package made through the API. */
  ifcSite?: Record<string, unknown>;
  usdProfile?: "look-v1";
}
const PACK_OPTION_KEYS: Record<PackKind, (keyof PackOptions)[]> = {
  previs: ["blockout", "visualOnly", "planScale", "paper", "usdProfile"],
  stage: ["blockout", "visualOnly", "planScale", "paper", "mvrHierarchy"],
  engine: ["blockout", "visualOnly", "textureSize", "lods", "collision"],
  bim: ["blockout", "visualOnly", "ifcSite"],
};
/** The options a pack uses, set ones only, in a fixed order. */
export function optionsFor(kind: PackKind, options: PackOptions): PackOptions {
  const out: Record<string, unknown> = {};
  for (const key of PACK_OPTION_KEYS[kind]) if (options[key] !== undefined) out[key] = options[key];
  return out as PackOptions;
}
export const optionKeysFor = (kind: PackKind) => PACK_OPTION_KEYS[kind];

export const PACKS: { kind: PackKind; short: string; title: string; description: string }[] = [
  { kind: "previs", short: "Previs", title: "Previs pack", description: "USD scene with layout and asset layers, generated meshes; cameras, shot list and plan views follow the Film lens." },
  { kind: "stage", short: "Stage", title: "Stage pack", description: "Layout as DXF and cut lists as CSV; plans at 1:50 and MVR with GDTF follow the Stage lens." },
  { kind: "engine", short: "Engine", title: "Engine pack", description: "GLB layout, generated meshes and a manifest for Unreal Engine 5, Unity 6 or Godot 4." },
  { kind: "bim", short: "BIM", title: "BIM pack", description: "IFC4 and DXF with exact geometry and measured boxes for generated objects, and a schedule as CSV." },
];
export const ENGINES = [
  { value: "ue5", label: "Unreal Engine 5" },
  { value: "unity6", label: "Unity 6" },
  { value: "godot4", label: "Godot 4" },
] as const;

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function curlFor(origin: string, sceneId: string, body: unknown) {
  return [
    `curl -X POST '${origin}/api/scenes/${sceneId}/exports'`,
    `  -H 'Content-Type: application/json'`,
    `  -H 'Cookie: scenographist_session=<your session>'`,
    `  -d '${JSON.stringify(body).replace(/'/g, "'\\''")}'`,
  ].join(" \\\n");
}

/** GET /api/exports/:id/readiness (#140), mirroring worker/services/export/readiness.ts. */
export type ReadinessFileState = "ready" | "expired" | "failed" | "cancelled" | "pending";
export interface PackageReadiness {
  id: string;
  kind: PackKind;
  status: PackageStatus["status"];
  ready: boolean;
  blockers: string[];
  createdAt: string;
  expiry?: PackageExpiry;
  validation?: ValidationSummary | null;
  source: {
    sceneId: string;
    sceneTitle: string;
    revision: number;
    take: { id: string; number: number | null; name: string | null; revision: number; available: boolean; /** False when the package itself did not record its take. */ recorded?: boolean } | null;
  };
  destination: { pack: PackKind; target: string | null; formats: string[]; options: Record<string, unknown> };
  units: { scene: string; display: "metric" | "imperial" };
  counts: { files: number; exact: number; visualOnly: number; ready: number; expired: number; failed: number; cancelled: number; pending: number };
  objects: { drawn: number; exact: number; proxies: { id: string; name: string; reason: string }[] };
  assumptions: string[];
  files: {
    path: string;
    writer: string;
    fidelity: "exact" | "visual_only";
    units: string;
    state: ReadinessFileState;
    detail: string | null;
    sizeBytes: number | null;
  }[];
}
