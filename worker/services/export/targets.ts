/**
 * Every export target with its status badge (#20). Only 'Built in' targets
 * appear in a package's file tree; the reason is shown on every other badge.
 * Keep docs/handoff-packages.md in step with this table.
 */
import type { PackKind } from "./registry";

export type TargetStatus = "Built in" | "Add-on" | "Soon" | "Desktop only";
export interface ExportTarget {
  id: string;
  pack: PackKind;
  label: string;
  status: TargetStatus;
  /** Writer ids that produce this target's files (Built in only). */
  writers?: string[];
  reason?: string;
}

export const EXPORT_TARGETS: ExportTarget[] = [
  { id: "previs-usd", pack: "previs", label: "USD scene (layout and asset layers)", status: "Built in", writers: ["usd-previs"] },
  { id: "previs-models", pack: "previs", label: "Generated meshes (GLB)", status: "Built in", writers: ["models"] },
  { id: "previs-cameras", pack: "previs", label: "Cameras and lights as USD layers", status: "Soon", reason: "Cameras with real lenses and the shared USD camera writer come with the Film lens (#15)." },
  { id: "previs-shotlist", pack: "previs", label: "Shot list (PDF)", status: "Soon", reason: "The shot list and the PDF writer are chosen by the Film lens (#15)." },
  { id: "previs-plan", pack: "previs", label: "Plan views (PDF)", status: "Soon", reason: "Plan views come with the Film lens (#15)." },
  { id: "previs-splat", pack: "previs", label: "World plate (PLY or SPZ)", status: "Soon", reason: "Scenes have no world until the World layer (#12) lands; its stored PLY or SPZ will be copied as visual only. No glTF splat file is written." },
  { id: "stage-dxf", pack: "stage", label: "Layout (DXF, 3D faces)", status: "Built in", writers: ["dxf-stage"] },
  { id: "stage-cutlist", pack: "stage", label: "Cut list (CSV)", status: "Built in", writers: ["build-sheet-cut-lists"], reason: "One file per build-sheet piece in the scene (#24)." },
  { id: "stage-plan", pack: "stage", label: "Ground plan and section at 1:50 (PDF)", status: "Soon", reason: "Drawn by the Stage lens (#16)." },
  { id: "stage-mvr", pack: "stage", label: "MVR with GDTF fixtures", status: "Soon", reason: "The light plot and fixtures come with the Stage lens (#16)." },
  { id: "engine-glb", pack: "engine", label: "Scene layout (GLB)", status: "Built in", writers: ["glb-engine"] },
  { id: "engine-models", pack: "engine", label: "Generated meshes (GLB)", status: "Built in", writers: ["models"] },
  { id: "engine-manifest", pack: "engine", label: "Engine manifest (JSON)", status: "Built in", writers: ["engine-manifest"] },
  { id: "engine-fbx", pack: "engine", label: "FBX", status: "Desktop only", reason: "FBX is written with Autodesk's desktop FBX SDK; no writer runs in a Worker. Engines import the GLB files directly." },
  { id: "engine-collision", pack: "engine", label: "Collision meshes", status: "Soon", reason: "Derived by the shared module the Games lens (#17) adds." },
  { id: "engine-lod", pack: "engine", label: "LODs", status: "Soon", reason: "LOD keys are persisted per object by the Games lens (#17)." },
  { id: "engine-textures", pack: "engine", label: "Separate texture files", status: "Soon", reason: "Textures stay embedded in each generated GLB until a GLB reader is added." },
  { id: "bim-ifc", pack: "bim", label: "IFC4", status: "Built in", writers: ["ifc"] },
  { id: "bim-dxf", pack: "bim", label: "DXF (interim for DWG)", status: "Built in", writers: ["dxf-bim"] },
  { id: "bim-dwg", pack: "bim", label: "DWG", status: "Desktop only", reason: "DWG is a proprietary binary format; writers (ODA, RealDWG) are desktop SDKs. Open the DXF in any DWG tool and save as DWG." },
  { id: "bim-schedule", pack: "bim", label: "Schedule (CSV)", status: "Built in", writers: ["schedule"], reason: "Grouped by group and kind until the Architecture lens (#18) adds its grouping module." },
  { id: "bim-usdz", pack: "bim", label: "USDZ for AR", status: "Soon", reason: "Needs a binary USD (usdc) writer, zip packaging and a Quick Look validation pass." },
];

export function builtInWriters(pack: PackKind): Set<string> {
  return new Set(
    EXPORT_TARGETS.filter((t) => t.pack === pack && t.status === "Built in").flatMap((t) => t.writers ?? []),
  );
}
