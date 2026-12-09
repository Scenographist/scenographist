/**
 * Writes the #145 frozen-take publication for a synthetic fixture
 * (default tests/fixtures/publication/frozen-take.json) as one local file drop:
 *   <out>/publication.json   publicationId, digest and manifest
 *   <out>/files/...          the delivered files (engine/scene.glb, materials.json)
 *   <out>/receipt.json       the local Connect v1 receipt (target null: no editor verified)
 *   <out>/runtime.json       which runtime rendered the bytes (Node here; the Worker differs, see docs)
 *   <out>/handoff-z-up.json  the mock receiver's proposed hand-off, Z up
 *   <out>/handoff-y-up.json  the same, Y up
 * Check it independently with scripts/receiving/check_publication.py.
 * Nothing is sent anywhere.
 * Usage: npx tsx scripts/receiving/publication-fixture.ts <out dir> [fixture.json]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import "../../shared/registrations";
import { sceneSchema } from "../../shared/scene";
import { publicationExchangeReceipt, receivePublication, type ReceiverFrame } from "../../shared/export/take-publication";
import { publishFrozenTake } from "../../worker/services/export/take-publication";

const out = process.argv[2];
if (!out) throw new Error("usage: publication-fixture.ts <out dir> [fixture.json]");
const fixturePath = process.argv[3] ?? new URL("../../tests/fixtures/publication/frozen-take.json", import.meta.url).pathname;
const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));
const snapshot = sceneSchema.parse(fixture.snapshot);
const { publication, files } = await publishFrozenTake(fixture.take, snapshot);
mkdirSync(out, { recursive: true });
for (const [path, bytes] of Object.entries(files)) {
  mkdirSync(dirname(join(out, "files", path)), { recursive: true });
  writeFileSync(join(out, "files", path), bytes);
}
const json = (name: string, value: unknown) => writeFileSync(join(out, name), JSON.stringify(value, null, 2) + "\n");
json("publication.json", publication);
json("runtime.json", { renderedBy: "node", version: process.versions.node, fixture: fixture.name });
json(
  "receipt.json",
  publicationExchangeReceipt(publication, { exchangeId: "exc_local_drop", connectionId: "conn_local_drop", ownerId: fixture.ownerId, at: fixture.take.createdAt }),
);
for (const [frame, name] of [["z-up-right", "handoff-z-up.json"], ["y-up-right", "handoff-y-up.json"]] as [ReceiverFrame, string][]) {
  const result = await receivePublication({ ...publication, files }, { endpoint: "editor-local-mock", projectId: snapshot.projectId, frame }, new Map());
  if (result.status === "refused") throw new Error(`${result.error}: ${result.details.join("; ")}`);
  json(name, { handoffDigest: result.handoffDigest, ...result.handoff });
}
console.log(`${publication.publicationId} ${publication.digest}`);
