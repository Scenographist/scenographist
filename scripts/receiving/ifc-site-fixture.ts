import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ifcSiteScene, site } from "../../tests/fixtures/exports/ifc-site";
import { writeIfc } from "../../worker/services/export/ifc";
import { writeDxf } from "../../worker/services/export/dxf";
import { openingScheduleCsv } from "../../shared/lens/arch/openings";

const [out] = process.argv.slice(2);
if (!out) throw new Error("Usage: node --import tsx scripts/receiving/ifc-site-fixture.ts OUTPUT");
await mkdir(out);
const a = ifcSiteScene(), b = structuredClone(a);
b.revision++;
b.objects[0].name = "Renamed west wall";
b.objects[1].name = "Renamed public opening";
const c = structuredClone(b);
c.objects[1].id = "replacement-opening";
for (const [name, scene] of [["A", a], ["B", b], ["C", c]] as const) {
  await writeFile(join(out, name + ".ifc"), writeIfc(scene, "2026-12-21T00:00:00.000Z", site));
}
await writeFile(join(out, "site.dxf"), writeDxf(a));
await writeFile(join(out, "openings.csv"), openingScheduleCsv(a, { revision: a.revision, take: { number: 1, name: "Survey A" } }));
