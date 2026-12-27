/**
 * Hand-written ASCII DXF writer, the interim CAD deliverable while DWG (a
 * proprietary binary format with no Worker-side writer) is 'Soon'. Every drawn
 * object becomes six 3DFACE entities in metres, Z up, on layer EXACT or
 * VISUAL_ONLY. A generated object is only ever its measured box here. With
 * `cut`, a wall has its openings cut out and those openings are not drawn.
 */
import type { Scene, SceneObject } from "../../../shared/scene";
import { openingCuts, type WallCut } from "../../../shared/lens/games/doorways";
import { apply, BOX_FACES, boxCorners, cutWallFaces, drawnObjects, num, rotationMatrix, toZUp, type Vec3 } from "./geometry";

function wallFaces(o: SceneObject, cut: WallCut): Vec3[][] {
  const m = rotationMatrix(o.rotation);
  return cutWallFaces(cut).map(({ corners }) => corners.map(([x, y, z]) => {
    const r = apply(m, [x * o.size.width, y * o.size.height, z * o.size.depth]);
    return toZUp([o.position.x + r[0], o.position.y + r[1], o.position.z + r[2]]);
  }));
}

export function writeDxf(scene: Scene, cut = false): string {
  const cuts = cut ? openingCuts(scene.objects) : null;
  const out: string[] = [];
  const g = (code: number, value: string | number) =>
    out.push(String(code), typeof value === "number" ? num(value) : value);
  g(999, `Scenographist export: ${scene.title.replace(/\s+/g, " ")} revision ${scene.revision}. Units metres.`);
  g(0, "SECTION");
  g(2, "HEADER");
  g(9, "$ACADVER");
  g(1, "AC1009");
  g(9, "$INSUNITS");
  g(70, 6);
  g(0, "ENDSEC");
  g(0, "SECTION");
  g(2, "TABLES");
  g(0, "TABLE");
  g(2, "LAYER");
  g(70, 2);
  for (const [name, colour] of [["EXACT", 8], ["VISUAL_ONLY", 30]] as const) {
    g(0, "LAYER");
    g(2, name);
    g(70, 0);
    g(62, colour);
    g(6, "CONTINUOUS");
  }
  g(0, "ENDTAB");
  g(0, "ENDSEC");
  g(0, "SECTION");
  g(2, "ENTITIES");
  for (const o of drawnObjects(scene)) {
    if (cuts?.doors.has(o.id)) continue;
    const layer = o.provenance === "exact" ? "EXACT" : "VISUAL_ONLY";
    const corners = boxCorners(o).map(toZUp), wall = cuts?.walls.get(o.id);
    for (const face of wall ? wallFaces(o, wall) : BOX_FACES.map((f) => f.map((ci) => corners[ci]))) {
      g(0, "3DFACE");
      g(8, layer);
      // A 3DFACE with three corners repeats the last one.
      (face.length === 3 ? [...face, face[2]] : face).forEach((p, k) => {
        g(10 + k, p[0]);
        g(20 + k, p[1]);
        g(30 + k, p[2]);
      });
    }
  }
  g(0, "ENDSEC");
  g(0, "EOF");
  return out.join("\n") + "\n";
}
