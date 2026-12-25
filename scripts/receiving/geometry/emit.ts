import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
const [tree, casesFile, out] = process.argv.slice(2);
const load = (p: string) => import(`${tree}/${p}`);
const { writeLayoutGlb } = await load("worker/services/export/glb.ts");
const { writeCollisionGlb } = await load("worker/services/export/collision.ts");
const { writeIfc } = await load("worker/services/export/ifc.ts");
const { sceneSchema } = await load("shared/scene.ts");
await load("shared/lens/stage/schema.ts");
for (const c of JSON.parse(readFileSync(casesFile, "utf8"))) {
  mkdirSync(`${out}/${c.name}`, { recursive: true });
  const scene = sceneSchema.parse(c.scene);
  writeFileSync(`${out}/${c.name}/scene.glb`, writeLayoutGlb(scene, true, true));
  writeFileSync(`${out}/${c.name}/collision.glb`, writeCollisionGlb(scene, { target: "godot4", profile: 2 }));
  writeFileSync(`${out}/${c.name}/scene.ifc`, writeIfc(scene, "2000-01-01T00:00:00.000Z", undefined, 2));
}
