import { drawingProofRequest } from "../../../shared/export/print-proof";
import { sceneSchema } from "../../../shared/scene";
import snapshot from "./default-scene.json";

export const proofRequest = drawingProofRequest.parse({
  format: "scenographist.print-proof/1", takeId: "Synthetic section A", takeDigest: "a".repeat(64), issue: 1,
  cut: { from: { x: -6, z: 0 }, to: { x: 6, z: 0 } }, scale: 50,
  paper: { width_mm: 2000, height_mm: 1000, bleed_mm: 5, finish: "matte proof" },
  labels: [{ lang: "tr", text: "Ağ-04" }, { lang: "tr", text: "Aş-04" },
    { lang: "ar", text: "مخطط المسرح" }, { lang: "ja", text: "舞台断面図" }],
  fonts: [
    { id: "latin", sha256: "48715a42ec242c21e9f02692891e147d022299a52e48d5e413e1a942193ffeda" },
    { id: "arabic", sha256: "63111b5b2e074dd48cc67692e0a2726d86ee94c1c37fe8598257b7b4e87e869e" },
    { id: "japanese", sha256: "c2f3b4d463500a2ddcd3849cded1fceeb9fd6d1c32e6cbecd568453ba50fc68f" },
  ],
});
export function proofScene() {
  const scene = sceneSchema.parse(snapshot);
  scene.objects[0].position.z = 0;
  return scene;
}
