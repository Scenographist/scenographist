import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { editorialFixture } from "../../tests/fixtures/exports/editorial";

const [out, num = "24", den = "1"] = process.argv.slice(2);
if (!out) throw new Error("Usage: node --import tsx scripts/receiving/editorial-fixture.ts OUTPUT [NUM DEN]");
const { plan, files, digest } = await editorialFixture({ num: Number(num), den: Number(den) });
await mkdir(out);
for (const [path, data] of files) {
  const target = join(out, "package", path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, data, { flag: "wx" });
}
await writeFile(join(out, "plan.json"), JSON.stringify(plan, null, 2), { flag: "wx" });
console.log(digest);
