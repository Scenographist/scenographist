/**
 * Writes the #145 frozen-take publication for the synthetic fixture
 * (tests/fixtures/publication/frozen-take.json) as one local file drop:
 *   <out>/publication.json   publicationId, digest and manifest
 *   <out>/files/...          the delivered files (engine/scene.glb, materials.json)
 *   <out>/handoff-z-up.json  the mock receiver's proposed hand-off, Z up
 *   <out>/handoff-y-up.json  the same, Y up
 * Nothing is sent anywhere. Usage: npx tsx scripts/receiving/publication-fixture.ts <out dir>
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import fixture from "../../tests/fixtures/publication/frozen-take.json" with { type: "json" };
import "../../shared/registrations";
import { sceneSchema } from "../../shared/scene";
import { receivePublication, type ReceiverFrame } from "../../shared/export/take-publication";
import { publishFrozenTake } from "../../worker/services/export/take-publication";

const out = process.argv[2];
if (!out) throw new Error("usage: publication-fixture.ts <out dir>");
const snapshot = sceneSchema.parse(fixture.snapshot);
const { publication, files } = await publishFrozenTake(fixture.take, snapshot);
for (const [path, bytes] of Object.entries(files)) {
  mkdirSync(dirname(join(out, "files", path)), { recursive: true });
  writeFileSync(join(out, "files", path), bytes);
}
writeFileSync(join(out, "publication.json"), JSON.stringify(publication, null, 2) + "\n");
for (const [frame, name] of [["z-up-right", "handoff-z-up.json"], ["y-up-right", "handoff-y-up.json"]] as [ReceiverFrame, string][]) {
  const result = await receivePublication({ ...publication, files }, { endpoint: "editor-local-mock", projectId: snapshot.projectId, frame }, new Map());
  if (result.status === "refused") throw new Error(`${result.error}: ${result.details.join("; ")}`);
  writeFileSync(join(out, name), JSON.stringify({ handoffDigest: result.handoffDigest, ...result.handoff }, null, 2) + "\n");
}
console.log(`${publication.publicationId} ${publication.digest}`);
