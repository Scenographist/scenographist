import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
const [tree, casesFile, out] = process.argv.slice(2);
const load = (p: string) => import(`${tree}/${p}`);
const { writeLayoutGlb } = await load("worker/services/export/glb.ts");
const { writeCollisionGlb } = await load("worker/services/export/collision.ts");
const { writeIfc } = await load("worker/services/export/ifc.ts");
const { sceneSchema } = await load("shared/scene.ts");
await load("shared/lens/stage/schema.ts");
let same = 0, changed: string[] = [];
for (const c of JSON.parse(readFileSync(casesFile, "utf8"))) {
  mkdirSync(`${out}/${c.name}`, { recursive: true });
  const scene = sceneSchema.parse(c.scene);
  writeFileSync(`${out}/${c.name}/scene.glb`, writeLayoutGlb(scene, true, "openings"));
  writeFileSync(`${out}/${c.name}/collision.glb`, writeCollisionGlb(scene, { target: "godot4", profile: 3 }));
  writeFileSync(`${out}/${c.name}/scene.ifc`, writeIfc(scene, "2000-01-01T00:00:00.000Z", undefined, 2));
  // Profile 2 cut doors only. A wall without windows must keep its bytes, and collision must not depend on the profile.
  const older = [writeLayoutGlb(scene, true, true), writeCollisionGlb(scene, { target: "godot4", profile: 2 })];
  const files = ["scene.glb", "collision.glb"].filter((name, i) => (i === 1 || !c.types.includes("window")) && !readFileSync(`${out}/${c.name}/${name}`).equals(older[i]));
  if (files.length) changed.push(`${c.name}: ${files}`); else same++;
}
console.log(`engine writer profile 3; ${same} cases agree with profile 2 where they must${changed.length ? `; changed: ${changed.join("; ")}` : ""}`);
process.exitCode = changed.length ? 1 : 0;
