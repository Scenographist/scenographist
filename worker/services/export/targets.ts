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
  /** Optional preset files must not change existing package manifests. */
  requiresExperience?: boolean;
  /** Listed only for a scene with cables, for the same reason. */
  requiresCables?: boolean;
}

export const EXPORT_TARGETS: ExportTarget[] = [
  ...(["previs","stage","bim","engine"] as const).map(pack=>({id:`${pack}-experience`,pack,label:"Saved experience plan (JSON)",status:"Built in" as const,writers:["experience-plan"],requiresExperience:true,reason:"Authored metre geometry and stable ordered IDs."})),
  ...(["previs","stage","bim","engine"] as const).map(pack=>({id:`${pack}-experience-packs`,pack,label:"Stand drawing (PDF), graphics schedule and visitor route sheet (CSV)",status:"Built in" as const,writers:["experience-packs"],requiresExperience:true,reason:"From the saved Experience/Exhibition preset (#140): dimensioned plan and elevation against the venue grid, one row per graphic surface, one row per ordered stop. Each states its units and source take revision."})),
  ...(["previs","stage","bim","engine"] as const).map(pack=>({id:`${pack}-experience-av`,pack,label:"Power/AV schedule (CSV)",status:"Built in" as const,writers:["experience-power-av"],requiresExperience:true,reason:"One row per saved relevant device with location, power and throw/range, each marked measured, assumed or missing, plus the open questions. Throw/range stays missing until the saved AV set-up (#201) is on main."})),
  ...(["previs","stage","bim","engine"] as const).map(pack=>({id:`${pack}-materials`,pack,label:"Scene material assignments (JSON)",status:"Built in" as const,writers:["scene-materials"],reason:"Palette IDs, owner names and inherited part assignments. Provider texture files are unchanged."})),
  ...(["previs","stage","bim","engine"] as const).map(pack=>({id:`${pack}-timing`,pack,label:"Cues and sound sources (JSON, CSV)",status:"Built in" as const,writers:["timing"],reason:"The saved score and sound layout, with each source's position (#543). Recordings are not copied, and nothing here plays a cue in the receiving application."})),
  ...(["previs","stage","bim","engine"] as const).map(pack=>({id:`${pack}-package-info`,pack,label:"Package details (JSON)",status:"Built in" as const,writers:["package-info"],reason:"The source scene, take and revision, the release that wrote the files, each file's units and axes, every object's ID and origin, and what is left out (#543)."})),
  ...(["previs","stage","bim","engine"] as const).map(pack=>({id:`${pack}-cables`,pack,label:"Cable schedule (CSV)",status:"Built in" as const,writers:["cable-schedule"],requiresCables:true,reason:"One row per cable with its ends and length, then totals by type (#1151). For planning only."})),
  { id: "previs-usd", pack: "previs", label: "USD scene (layout and asset layers)", status: "Built in", writers: ["usd-previs"], reason: "Written with the shared USD writer (#15): centimetres, Y up." },
  { id: "previs-models", pack: "previs", label: "Generated meshes (GLB)", status: "Built in", writers: ["models"] },
  { id: "previs-cameras", pack: "previs", label: "Cameras and lights as USD layers", status: "Built in", writers: ["usd-cameras-lights"], reason: "Film lens cameras (#15) and Stage lens fixtures (#16); each layer is written only when the scene has them." },
  { id: "previs-shotlist", pack: "previs", label: "Shot list (PDF, CSV)", status: "Built in", writers: ["film-shotlist", "film-shots"], reason: "From the Film lens (#15); written when the scene has shots." },
  { id: "previs-plan", pack: "previs", label: "Camera plan (PDF)", status: "Built in", writers: ["film-plan"] },
  { id: "previs-splat", pack: "previs", label: "World plate (PLY or SPZ)", status: "Built in", writers: ["world-splat"], reason: "The world's stored PLY or SPZ (#12), copied as visual only. No glTF splat file is written." },
  { id: "stage-dxf", pack: "stage", label: "Layout (DXF, 3D faces)", status: "Built in", writers: ["dxf-stage"] },
  { id: "stage-cutlist", pack: "stage", label: "Cut list (CSV)", status: "Built in", writers: ["build-sheet-cut-lists"], reason: "One file per build-sheet piece in the scene (#24)." },
  { id: "stage-plan", pack: "stage", label: "Ground plan and section at 1:50 (PDF)", status: "Built in", writers: ["stage-drawings"], reason: "Drawn by the Stage lens (#16)." },
  { id: "stage-mvr", pack: "stage", label: "MVR with GDTF fixtures", status: "Built in", writers: ["stage-mvr"], reason: "From the Stage lens (#16); written when the scene has fixtures. GDTF profiles are generic." },
  { id: "engine-glb", pack: "engine", label: "Scene layout (GLB)", status: "Built in", writers: ["glb-engine"] },
  { id: "engine-models", pack: "engine", label: "Generated meshes (GLB)", status: "Built in", writers: ["models"] },
  { id: "engine-manifest", pack: "engine", label: "Engine manifest (JSON)", status: "Built in", writers: ["engine-manifest"] },
  { id: "engine-fbx", pack: "engine", label: "FBX", status: "Built in", writers: ["models-fbx"], reason: "Copied when the provider returned an FBX for the generated object (Meshy does; Tripo does not). No FBX is converted: there is no FBX writer that runs in a Worker." },
  { id: "engine-collision", pack: "engine", label: "Collision meshes (GLB)", status: "Built in", writers: ["engine-collision"], reason: "From the Games lens collider module (#17)." },
  { id: "engine-lod", pack: "engine", label: "LODs", status: "Built in", writers: ["engine-lods"], reason: "Source-bound LODs saved by the Games lens (#17), copied as stored. Unbound or stale-source sets are omitted with a warning." },
  { id: "engine-textures", pack: "engine", label: "Separate texture files", status: "Soon", reason: "Textures stay embedded in each generated GLB until a GLB reader is added." },
  { id: "bim-ifc", pack: "bim", label: "IFC4", status: "Built in", writers: ["ifc"], reason: "Metres, Z up. Supported authored boxes/ramp/stair profiles; other geometry remains labelled proxies. Generic BIM classes, without engineering certification." },
  { id: "bim-dxf", pack: "bim", label: "DXF (interim for DWG)", status: "Built in", writers: ["dxf-bim"] },
  { id: "bim-dwg", pack: "bim", label: "DWG", status: "Desktop only", reason: "DWG is a proprietary binary format; writers (ODA, RealDWG) are desktop SDKs. Open the DXF in any DWG tool and save as DWG." },
  { id: "bim-schedule", pack: "bim", label: "Schedule (CSV)", status: "Built in", writers: ["schedule"], reason: "Grouped by the Architecture lens (#18): by asset/name, size and finish. Includes schedule-map.json linking CSV records to source and IFC identifiers." },
  { id: "bim-arch-sheets", pack: "bim", label: "Dimensioned plan (PDF) and opening schedule (CSV)", status: "Built in", writers: ["arch-sheets"], reason: "From the Architecture lens (#18, #140): walls, openings and rooms on the plan; one schedule row per opening with its host wall. Written when the scene has a wall or opening; each states its source take and revision." },
  { id: "bim-usdz", pack: "bim", label: "USDZ for AR", status: "Built in", writers: ["models-usdz"], reason: "Copied when the provider returned a USDZ for the generated object (Meshy does; Tripo does not). No USDZ is converted." },
];

export function builtInWriters(pack: PackKind): Set<string> {
  return new Set(
    EXPORT_TARGETS.filter((t) => t.pack === pack && t.status === "Built in").flatMap((t) => t.writers ?? []),
  );
}
