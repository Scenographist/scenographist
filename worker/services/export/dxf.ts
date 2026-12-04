/**
 * Hand-written ASCII DXF writer, the interim CAD deliverable while DWG (a
 * proprietary binary format with no Worker-side writer) is 'Soon'. Every drawn
 * object becomes six 3DFACE entities in metres, Z up, on layer EXACT or
 * VISUAL_ONLY. A generated object is only ever its measured box here.
 */
import type { Scene } from "../../../shared/scene";
import { BOX_FACES, boxCorners, drawnObjects, num, toZUp } from "./geometry";

export function writeDxf(scene: Scene): string {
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
    const layer = o.provenance === "exact" ? "EXACT" : "VISUAL_ONLY";
    const corners = boxCorners(o).map(toZUp);
    for (const face of BOX_FACES) {
      g(0, "3DFACE");
      g(8, layer);
      face.forEach((ci, k) => {
        const p = corners[ci];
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
