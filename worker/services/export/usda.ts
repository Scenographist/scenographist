/**
 * Hand-written USD (usda text) writer for the Previs pack. scene.usda is the
 * root layer and sublayers layout.usda (every drawn object as a Cube at its
 * measured size) and assets.usda (one prim per generated object pointing at its
 * stored GLB under models/, marked visual only). Lights and cameras layers come
 * from lens-film (#15) and are not written here.
 */
import type { Scene, SceneObject } from "../../../shared/scene";
import { drawnObjects, num } from "./geometry";

const header = (scene: Scene, doc: string) =>
  `#usda 1.0
(
    defaultPrim = "Scene"
    doc = "${esc(doc)}"
    metersPerUnit = 1
    upAxis = "Y"
)
`;

function esc(s: string) {
  return s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, " ");
}

/** USD prim names: letters, digits and underscores, not starting with a digit. */
export function primName(o: Pick<SceneObject, "id">) {
  const n = o.id.replace(/[^A-Za-z0-9_]/g, "_");
  return /^[0-9]/.test(n) ? `_${n}` : n;
}

const v = (a: number, b: number, c: number) => `(${num(a)}, ${num(b)}, ${num(c)})`;

export function writeRootUsda(scene: Scene): string {
  return `${header(scene, `${scene.title} — Scenographist previs export, revision ${scene.revision}`).replace(
    ")\n",
    `    subLayers = [\n        @./assets.usda@,\n        @./layout.usda@\n    ]\n)\n`,
  )}
def Xform "Scene"
{
}
`;
}

export function writeLayoutUsda(scene: Scene): string {
  const prims = drawnObjects(scene)
    .map(
      (o) => `    def Cube "${primName(o)}" (
        customData = {
            string scenographistId = "${esc(o.id)}"
            string provenance = "${o.provenance}"
            string status = "${o.status}"
        }
    )
    {
        string displayName = "${esc(o.name)}"
        double size = 1
        double3 xformOp:translate = ${v(o.position.x, o.position.y, o.position.z)}
        float3 xformOp:rotateXYZ = ${v(o.rotation.x, o.rotation.y, o.rotation.z)}
        float3 xformOp:scale = ${v(o.size.width, o.size.height, o.size.depth)}
        uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:rotateXYZ", "xformOp:scale"]
        color3f[] primvars:displayColor = [${o.provenance === "exact" ? "(0.44, 0.47, 0.46)" : "(0.6, 0.6, 0.6)"}]
    }
`,
    )
    .join("\n");
  return `${header(scene, "Layout layer: every object as a box at its size in metres")}
def Xform "Scene"
{
    def Scope "Layout"
    {
${prims}    }
}
`;
}

export function writeAssetsUsda(scene: Scene): string {
  const prims = drawnObjects(scene)
    .filter((o) => o.asset)
    .map(
      (o) => `    def Xform "${primName(o)}" (
        customData = {
            string scenographistId = "${esc(o.id)}"
            string provenance = "visual only"
            asset sourceMesh = @../models/${o.id}.glb@
        }
    )
    {
        double3 xformOp:translate = ${v(o.position.x, o.position.y, o.position.z)}
        float3 xformOp:rotateXYZ = ${v(o.rotation.x, o.rotation.y, o.rotation.z)}
        uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:rotateXYZ"]
    }
`,
    )
    .join("\n");
  return `${header(scene, "Assets layer: generated meshes (visual only), stored as GLB under models/")}
def Xform "Scene"
{
    def Scope "Assets"
    {
${prims}    }
}
`;
}
