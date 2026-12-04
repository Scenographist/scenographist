/** Client mirror of the export API (#20); see worker/routes/exports.ts. */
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
}
export interface PackagePlan {
  kind: PackKind;
  files: PlannedFile[];
  warnings: string[];
  targets: ExportTarget[];
  totalBytes: number;
}
export interface PackageStatus {
  id: string;
  status: "queued" | "running" | "succeeded" | "failed";
  error: string | null;
  files: (Omit<PlannedFile, "estimatedBytes"> & {
    sizeBytes: number | null;
    status: string;
    error: string | null;
    url: string | null;
  })[];
}
export const PACKS: { kind: PackKind; title: string; description: string }[] = [
  { kind: "previs", title: "Previs pack", description: "USD scene with layout and asset layers, generated meshes; cameras, shot list and plan views follow the Film lens." },
  { kind: "stage", title: "Stage pack", description: "Layout as DXF and cut lists as CSV; plans at 1:50 and MVR with GDTF follow the Stage lens." },
  { kind: "engine", title: "Engine pack", description: "GLB layout, generated meshes and a manifest for Unreal Engine 5, Unity 6 or Godot 4." },
  { kind: "bim", title: "BIM pack", description: "IFC4 and DXF with exact geometry and measured boxes for generated objects, and a schedule as CSV." },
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
