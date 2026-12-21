import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { externalReturnFixture } from "../../tests/fixtures/publication/external-return";

const [out] = process.argv.slice(2);
if (!out) throw new Error("Usage: node --import tsx scripts/receiving/external-return-fixture.ts OUTPUT");
const { current, publication, files, returned } = await externalReturnFixture();
await mkdir(out);
for (const [name, value] of Object.entries({
  "sent.json": publication.manifest, "case-edits.json": returned, "current.json": current,
})) await writeFile(join(out, name), JSON.stringify(value, null, 2), { flag: "wx" });
await writeFile(join(out, "sent.glb"), files["engine/scene.glb"], { flag: "wx" });
console.log(publication.digest);
