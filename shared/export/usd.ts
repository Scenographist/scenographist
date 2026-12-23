// Shared USD writer (#15). Writes text USD (.usda). handoff-packages (#20)
// adds layout, asset and light layers on the same module.
//
// Units: the stage is authored in centimetres (metersPerUnit = 0.01). USD's
// camera schema expresses focalLength and apertures in tenths of a scene
// unit, so with centimetres they are millimetres and read the same in tools
// that follow the schema and tools that assume millimetres. Up axis is Y,
// matching the scene. Verifying the target previs tools' import is an open
// question on #15.
import type { Scene, SceneObject } from "../scene";
import { cameraOptics } from "../lens/film/optics";
import type { CameraParams } from "../lens/film/schema";
import { provenanceMark } from "./drawing";

type Value = string | number | boolean | number[] | { raw: string };
export interface UsdPrim {
  type: string;
  name: string;
  attributes?: { decl: string; value?: Value }[];
  children?: UsdPrim[];
  metadata?: Record<string, string>;
}
const ident = (name: string) => {
  const s = name.replace(/[^A-Za-z0-9_]/g, "_");
  return /^[0-9]/.test(s) ? `_${s}` : s || "_";
};
function format(v: Value): string {
  if (typeof v === "object" && !Array.isArray(v)) return v.raw;
  if (typeof v === "string") return JSON.stringify(v);
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(9)));
  return `(${v.map(format).join(", ")})`;
}
function prim(p: UsdPrim, depth: number): string {
  const pad = "    ".repeat(depth);
  const meta = p.metadata
    ? ` (\n${Object.entries(p.metadata).map(([k, v]) => `${pad}    ${k} = ${v}`).join("\n")}\n${pad})`
    : "";
  const attrs = (p.attributes ?? []).map((a) => `${pad}    ${a.decl}${a.value === undefined ? "" : ` = ${format(a.value)}`}`);
  const kids = (p.children ?? []).map((c) => prim(c, depth + 1));
  return `${pad}def ${p.type} "${p.name}"${meta}\n${pad}{\n${[...attrs, ...kids].join("\n")}\n${pad}}`;
}
export function usdaStage(opts: {
  defaultPrim: string;
  doc: string;
  customLayerData?: Record<string, string>;
  prims: UsdPrim[];
}) {
  const data = Object.entries(opts.customLayerData ?? {})
    .map(([k, v]) => `        string ${k} = ${JSON.stringify(v)}`)
    .join("\n");
  return `#usda 1.0
(
    defaultPrim = "${opts.defaultPrim}"
    doc = ${JSON.stringify(opts.doc)}
    metersPerUnit = 0.01
    upAxis = "Y"${data ? `\n    customLayerData = {\n${data}\n    }` : ""}
)

${opts.prims.map((p) => prim(p, 0)).join("\n\n")}
`;
}
const CM = 100;
export function cameraPrim(o: SceneObject): UsdPrim {
  const p = o.params as CameraParams;
  const { gate } = cameraOptics(p);
  return {
    type: "Camera",
    name: ident(o.name),
    attributes: [
      { decl: "float focalLength", value: p.focalLength },
      { decl: "float horizontalAperture", value: gate.width },
      { decl: "float verticalAperture", value: gate.height },
      { decl: "float focusDistance", value: p.focusDistance * CM },
      { decl: "float fStop", value: p.aperture },
      { decl: "float2 clippingRange", value: [1, 1000000] },
      { decl: "string scenographist:id", value: o.id },
      { decl: "string scenographist:name", value: o.name },
      { decl: "string scenographist:sensorFormat", value: p.sensorFormat },
      { decl: "float scenographist:sensorWidth", value: p.sensorWidth },
      { decl: "float scenographist:sensorHeight", value: p.sensorHeight },
      { decl: "string scenographist:aspect", value: p.aspect },
      { decl: "string scenographist:provenance", value: o.provenance },
      { decl: "double3 xformOp:translate", value: [o.position.x * CM, o.position.y * CM, o.position.z * CM] },
      // The scene applies X, then Y, then Z, which is USD's rotateXYZ.
      { decl: "float3 xformOp:rotateXYZ", value: [o.rotation.x, o.rotation.y, o.rotation.z] },
      { decl: "uniform token[] xformOpOrder", value: { raw: '["xformOp:translate", "xformOp:rotateXYZ"]' } },
    ],
  };
}
/** Cameras file: one Camera prim per scene camera under /Cameras. */
export function camerasUsda(scene: Scene) {
  const cameras = scene.objects.filter((o) => o.kind === "camera");
  return usdaStage({
    defaultPrim: "Cameras",
    doc: `${scene.title} — cameras`,
    customLayerData: {
      scenographistScene: scene.id,
      scenographistProvenance: provenanceMark(scene.objects.filter((o) => o.visible)),
    },
    prims: [{ type: "Xform", name: "Cameras", children: uniqueNames(cameras.map(cameraPrim)) }],
  });
}
export function uniqueNames(prims: UsdPrim[]) {
  const reserved = new Set(prims.map(p => p.name));
  const seen = new Set<string>();
  return prims.map(p => {
    if (!seen.has(p.name)) { seen.add(p.name); return p; }
    let i = 2, name = `${p.name}_${i}`;
    while (seen.has(name) || reserved.has(name)) name = `${p.name}_${++i}`;
    seen.add(name);
    return { ...p, name };
  });
}
