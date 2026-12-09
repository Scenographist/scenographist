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
 * Usage: npx tsx scripts/receiving/publication-fixture.ts <out dir> [fixture.json] [--stored <dir>]
 * With --stored, the delivered files are the bytes in <dir> (engine/scene.glb and
 * materials.json, as a stored package returned them), sealed and never re-rendered.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import "../../shared/registrations";
import { sceneSchema } from "../../shared/scene";
import { publicationExchangeReceipt, receivePublication, type ReceiverFrame } from "../../shared/export/take-publication";
import { publishFrozenTake } from "../../worker/services/export/take-publication";

const args = process.argv.slice(2);
const storedAt = args.indexOf("--stored");
const storedDir = storedAt >= 0 ? args.splice(storedAt, 2)[1] : null;
const out = args[0];
if (!out) throw new Error("usage: publication-fixture.ts <out dir> [fixture.json] [--stored <dir>]");
const fixturePath = args[1] ?? new URL("../../tests/fixtures/publication/frozen-take.json", import.meta.url).pathname;
const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));
const snapshot = sceneSchema.parse(fixture.snapshot);
const stored = storedDir
  ? Object.fromEntries(["engine/scene.glb", "materials.json"].map((p) => [p, new Uint8Array(readFileSync(join(storedDir, p)))]))
  : undefined;
const { publication, files } = await publishFrozenTake(fixture.take, snapshot, stored);
mkdirSync(out, { recursive: true });
for (const [path, bytes] of Object.entries(files)) {
  mkdirSync(dirname(join(out, "files", path)), { recursive: true });
  writeFileSync(join(out, "files", path), bytes);
}
const json = (name: string, value: unknown) => writeFileSync(join(out, name), JSON.stringify(value, null, 2) + "\n");
json("publication.json", publication);
json(
  "runtime.json",
  storedDir
    ? { renderedBy: "workerd", retrievedVia: "GET /api/exports/:id/archive", sealedBy: "node", version: process.versions.node, fixture: fixture.name }
    : { renderedBy: "node", version: process.versions.node, fixture: fixture.name },
);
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
