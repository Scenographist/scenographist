/**
 * What a handoff package is, in the package itself (#543): the frozen source,
 * the release and writer profiles, the frame of every geometry file and how it
 * names objects, where each object's geometry came from, and what is left out.
 *
 * Whoever receives only the ZIP can then tell two revisions apart and rebuild
 * the source. It never names a storage key, an account or a recipient, and it
 * holds no digest of the other files: a package receipt does that (#559).
 */
import { CAD_KIND } from "../native-cad/saved";
import { effectiveMaterialKey, type Scene } from "../scene";
import { displayUnitsFor } from "../units";
import { fileUnits } from "./file-units";

export const PACKAGE_INFO_FORMAT = "scenographist.package-info/v1" as const;
export const PACKAGE_INFO_WRITER = "package-info" as const;
export const PACKAGE_INFO_PATH = "package-info.json" as const;

interface GeometryFile {
  frame: { metresPerUnit: number; upAxis: "Y" | "Z"; handedness: "right"; fromScene: string };
  /** Where a reader finds the Scenographist object ID, or null when the file has none. */
  objectId: string | null;
  notCarried: string[];
}
const Y_UP = "x, y, z", Z_UP = "x, -z, y";
const frame = (metresPerUnit: number, upAxis: "Y" | "Z") => ({ metresPerUnit, upAxis, handedness: "right" as const, fromScene: upAxis === "Y" ? Y_UP : Z_UP });
const usd = (notCarried: string[]): GeometryFile => ({ frame: frame(0.01, "Y"), objectId: "scenographist:id on each prim", notCarried });
const dxf: GeometryFile = { frame: frame(1, "Z"), objectId: null, notCarried: ["object names and IDs", "parents", "materials", "lights", "cues", "sound"] };
/** Only what each writer does today. The import tests read the files and hold this table to them. */
export const GEOMETRY_FILES: Record<string, GeometryFile> = {
  "usd-previs": usd(["cues", "sound"]),
  "usd-cameras-lights": usd(["measured photometry", "cues", "sound"]),
  "dxf-stage": dxf,
  "dxf-bim": dxf,
  ifc: { frame: frame(1, "Z"), objectId: "ScenographistId property on each element; bim/schedule-map.json lists the GlobalIds", notCarried: ["light output", "cues", "sound", "structural or code properties"] },
  "stage-mvr": { frame: frame(0.001, "Z"), objectId: "SourceObject id for each uuid in UserData", notCarried: ["scenery", "measured photometry", "cues", "sound"] },
  "glb-engine": { frame: frame(1, "Y"), objectId: "extras.id on each object node", notCarried: ["light sources", "camera lenses", "cues", "sound"] },
  "engine-collision": { frame: frame(1, "Y"), objectId: "extras.objectId on each node", notCarried: ["materials", "cues", "sound"] },
};
/** Meshes copied as they were generated or uploaded: one per object, in their own units and frame. */
const COPIED = new Set(["models", "models-fbx", "models-usdz", "engine-lods"]);

export interface PackageInfoInput {
  kind: string;
  sceneId: string;
  take: { id: string; number: number | null; name: string | null } | null;
  /** SHA-256 of the canonical JSON of the whole frozen scene, as a receipt states it. */
  snapshotSha256: string;
  release: string | null;
  profiles: Record<string, number>;
  settings: Record<string, unknown>;
  /** The scene the files were written from. */
  scene: Scene;
  files: { path: string; writer: string; fidelity: string }[];
  /** The copied files that hold an object's mesh. */
  meshPaths(objectId: string): string[];
  limitations: string[];
}

export function packageInfo(input: PackageInfoInput) {
  const { scene } = input, display = displayUnitsFor(scene);
  const geometry = (writer: string) => {
    const g = GEOMETRY_FILES[writer];
    if (!g) return COPIED.has(writer) ? { objectId: "file name" } : {};
    return writer === "ifc" && input.settings.ifcSite ? { ...g, frame: { ...g.frame, fromScene: `${Z_UP}, then settings.ifcSite` } } : g;
  };
  return {
    format: PACKAGE_INFO_FORMAT,
    source: { sceneId: input.sceneId, title: scene.title, sceneRevision: scene.revision, take: input.take, snapshotSha256: input.snapshotSha256 },
    writer: { application: "Scenographist", release: input.release, profiles: input.profiles },
    package: { kind: input.kind, settings: input.settings },
    sceneFrame: { units: "m", upAxis: "Y", handedness: "right" },
    files: input.files.map((f) => ({
      path: f.path, writer: f.writer, fidelity: f.fidelity, units: fileUnits(f.writer, f.path, display),
      ...geometry(f.writer),
    })),
    objects: scene.objects.map((o) => {
      const recipe = o.kind === CAD_KIND ? (o.params as { recipeSha256?: unknown }).recipeSha256 : undefined;
      return {
        id: o.id, name: o.name, kind: o.kind, parentId: o.parentId, visible: o.visible, status: o.status,
        material: effectiveMaterialKey(scene, o),
        provenance: { dimensions: o.provenance, geometry: typeof recipe === "string" ? "parametric recipe" : o.asset ? "generated or uploaded mesh" : "scene primitive", ...(typeof recipe === "string" ? { recipeSha256: recipe } : {}) },
        meshes: input.meshPaths(o.id),
      };
    }),
    limitations: input.limitations,
    notIncluded: ["file digests: see the package receipt", "the provider, licence and rights of a generated or uploaded mesh", "import results from any receiving application", "structural, rigging, fire or building-code approval"],
  };
}
