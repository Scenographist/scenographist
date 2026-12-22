import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { mvrPatchCsv, rigMvr } from "../../shared/export/mvr";
import { sparseStageScenes } from "../../tests/fixtures/mvr/sparse-stage";

const [out] = process.argv.slice(2);
if (!out) throw new Error("Usage: node --import tsx scripts/receiving/sparse-stage-fixture.ts OUTPUT");
await mkdir(out);
for (const row of sparseStageScenes()) {
  for (const hierarchy of ["nested", "flat"] as const) await writeFile(join(out, row.id + "-" + hierarchy + ".mvr"), rigMvr(row.scene, { hierarchy }));
  await writeFile(join(out, row.id + "-patch.csv"), mvrPatchCsv(row.scene));
  await writeFile(join(out, row.id + "-source.json"), JSON.stringify(row.scene));
}
