import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { filmContinuityScene } from "../../tests/fixtures/exports/film-continuity";
import { filmPlanPdf } from "../../shared/export/plans";
import { camerasUsda } from "../../shared/export/usd";

const [out] = process.argv.slice(2);
if (!out) throw new Error("Usage: node --import tsx scripts/receiving/film-continuity-fixture.ts OUTPUT");
const scene = filmContinuityScene();
await mkdir(out);
await writeFile(join(out, "cameras.usda"), camerasUsda(scene));
await writeFile(join(out, "plan.pdf"), await filmPlanPdf(scene, "cam-0", 50));
