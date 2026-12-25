// Writes one scene through each production exchange writer, twice, for exchange_check.py. Usage: exchange.ts TREE DIR
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
const [tree, dir] = process.argv.slice(2);
const load = (p: string) => import(`${tree}/${p}`);
await load("shared/registrations.ts");
const { sceneSchema } = await load("shared/scene.ts");
const { writeLayoutGlb } = await load("worker/services/export/glb.ts");
const { writeCollisionGlb } = await load("worker/services/export/collision.ts");
const { writeIfc } = await load("worker/services/export/ifc.ts");
const { writeDxf } = await load("worker/services/export/dxf.ts");
const usd = await load("worker/services/export/usda.ts");
const scene = sceneSchema.parse(JSON.parse(readFileSync(`${dir}/scene.json`, "utf8")));
for (const tag of ["", ".again"]) {
  writeFileSync(`${dir}/scene${tag}.glb`, writeLayoutGlb(scene, true, true));
  writeFileSync(`${dir}/collision${tag}.glb`, writeCollisionGlb(scene, { target: "godot4", profile: 2 }));
  writeFileSync(`${dir}/scene${tag}.ifc`, writeIfc(scene, "2000-01-01T00:00:00.000Z", undefined, 2));
  writeFileSync(`${dir}/scene${tag}.dxf`, writeDxf(scene));
}
mkdirSync(`${dir}/usd`, { recursive: true });
writeFileSync(`${dir}/usd/scene.usda`, usd.writeRootUsda(scene, true));
writeFileSync(`${dir}/usd/layout.usda`, usd.writeLayoutUsda(scene, true));
writeFileSync(`${dir}/usd/assets.usda`, usd.writeAssetsUsda(scene));
writeFileSync(`${dir}/usd/looks.usda`, usd.writeLooksUsda(scene));
