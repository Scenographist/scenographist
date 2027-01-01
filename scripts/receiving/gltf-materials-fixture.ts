/** Writes the layout GLB that scripts/receiving/check_gltf_materials.py reads. */
import { writeFile } from "node:fs/promises";
import { usdLookScene } from "../../tests/fixtures/exports/usd-look";
import { writeLayoutGlb } from "../../worker/services/export/glb";

const [out] = process.argv.slice(2);
if (!out) throw new Error("Usage: node --import tsx scripts/receiving/gltf-materials-fixture.ts FILE.glb");
await writeFile(out, writeLayoutGlb(usdLookScene(), true), { flag: "wx" });
