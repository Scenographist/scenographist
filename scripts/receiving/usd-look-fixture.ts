import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { usdLookScene } from "../../tests/fixtures/exports/usd-look";
import { contributor, type ExportContext } from "../../worker/services/export/registry";
import "../../worker/services/export/contributors";

const [out] = process.argv.slice(2);
if (!out) throw new Error("Usage: node --import tsx scripts/receiving/usd-look-fixture.ts OUTPUT");
const scene = usdLookScene(), ctx = { scene, options: { usdProfile: "look-v1" } } as ExportContext;
await mkdir(out);
await mkdir(join(out, "previs"));
for (const id of ["usd-previs", "usd-cameras-lights"]) {
  const writer = contributor(id)!;
  const extra = await writer.load!(ctx);
  for (const file of writer.plan(scene, extra)) {
    await writeFile(join(out, file.path), await writer.write(file.path, scene, extra, ctx), { flag: "wx" });
  }
}
