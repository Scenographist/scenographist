import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { approvePortable, portableFiles } from "../../tests/fixtures/exports/portable-handoff";

const [out] = process.argv.slice(2);
if (!out) throw new Error("Usage: node --import tsx scripts/receiving/portable-fixture.ts OUTPUT");
await mkdir(out);
const files = portableFiles(), { approval, digest } = await approvePortable(files);
for (const [name, bytes] of files) {
  const target = join(out, "package", name);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, bytes, { flag: "wx" });
}
await writeFile(join(out, "inventory.json"), JSON.stringify(approval, null, 2), { flag: "wx" });
console.log(digest);
