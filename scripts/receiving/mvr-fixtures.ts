/**
 * Writes the #144 oriented-rig fixtures (tests/fixtures/mvr/rigs.json) as the
 * Stage package writes them (stage/rig.mvr via rigMvr with default options),
 * next to each rig's source scene document. Each rig is also written flat
 * (<id>-flat.mvr) with the Stage package's own option, mvrHierarchy "flat"
 * (#208), so the receiver check runs on the file users download. Its
 * reference scene (<id>-flat.scene.json) is the same world-space objects with
 * parent links removed.
 * Usage: npx tsx scripts/receiving/mvr-fixtures.ts <out dir>
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import rigs from "../../tests/fixtures/mvr/rigs.json" with { type: "json" };
import "../../shared/registrations";
import { sceneSchema } from "../../shared/scene";
import { rigMvr } from "../../shared/export/mvr";

const out = process.argv[2];
if (!out) throw new Error("usage: mvr-fixtures.ts <out dir>");
mkdirSync(out, { recursive: true });
for (const rig of rigs) {
  const scene = sceneSchema.parse(rig.scene);
  writeFileSync(join(out, `${rig.id}.mvr`), rigMvr(scene));
  writeFileSync(join(out, `${rig.id}.scene.json`), JSON.stringify(scene));
  // Stored transforms are world-space, so dropping parents keeps every pose.
  const flat = sceneSchema.parse({
    ...scene,
    objects: scene.objects.map((o) => ({ ...o, parentId: null })),
  });
  writeFileSync(join(out, `${rig.id}-flat.mvr`), rigMvr(scene, { hierarchy: "flat" }));
  writeFileSync(join(out, `${rig.id}-flat.scene.json`), JSON.stringify(flat));
}
console.log(`${rigs.length} rigs (nested and flat) written to ${out}`);
