/**
 * Three takes and their engine packs of one synthetic scene, for the importers in integrations/ (#1289 to #1291).
 *   node --import tsx scripts/receiving/importer-fixture.ts OUT
 * Written by the production writers and sealed by the production code. Between A and B: the chair moves, the
 * plinth changes material, the statue goes, a lamp arrives and the wall's door gets wider.
 * C is B after three edits made in Blender were accepted in Studio.
 *   take-A.zip, take-B.zip, take-C.zip        what Publish serves
 *   current-A.json, current-B.json, ...       the scene at each take
 *   engine-ue5-A.zip, engine-ue5-A.receipt.json (and unity6, B and C)
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import "../../shared/registrations";
import { sceneSchema, type Scene } from "../../shared/scene";
import { canonicalJson, sha256Hex } from "../../shared/export/take-publication";
import { PACKAGE_RECEIPT_FORMAT, packageReceiptSchema, receiptDigest, statedFormat } from "../../shared/export/package-receipt";
import { publishFrozenTake } from "../../worker/services/export/take-publication";
import { contributor, type ExportContext } from "../../worker/services/export/registry";
import { defaultGamesSettings } from "../../shared/lens/games/schema";
import { writeLayoutGlb } from "../../worker/services/export/glb";
import "../../worker/services/export/contributors";

/** A fixed time, so that the same code writes the same ZIP and a record's digests can be checked. */
const zip = (files: Record<string, Uint8Array>) => zipSync(files, { mtime: "1980-01-01T00:00:00" });

const [out] = process.argv.slice(2);
if (!out) throw new Error("Usage: importer-fixture.ts OUT");
mkdirSync(out, { recursive: true });
const saved = JSON.parse(readFileSync(new URL("../../tests/fixtures/publication/frozen-take.json", import.meta.url), "utf8"));
const base = sceneSchema.parse(saved.snapshot);
const object = (id: string, over: object) => ({ ...base.objects[1], id, name: id, asset: null, material: null, parentId: null, provenance: "exact" as const, params: {}, ...over });
const modelKey = "users/u/models/statue.glb", lodKey = "users/u/lods/statue.glb";

const a: Scene = structuredClone(base);
a.objects[0].name = a.objects[1].name = "Bench";
a.objects.push(
  object("wall", { name: "Wall", kind: "wall", position: { x: 0, y: 1.5, z: -5 }, size: { width: 6, height: 3, depth: 0.2 }, rotation: { x: 0, y: 0, z: 0 } }) as Scene["objects"][number],
  object("door", { name: "Door", kind: "opening", parentId: "wall", params: { type: "door" }, position: { x: 0, y: 1.05, z: -5 }, size: { width: 1, height: 2.1, depth: 0.2 }, rotation: { x: 0, y: 0, z: 0 } }) as Scene["objects"][number],
  object("ramp", { name: "Ramp", kind: "ramp", position: { x: 4, y: 0.3, z: 2 }, size: { width: 1, height: 0.6, depth: 3 }, rotation: { x: 0, y: 25, z: 0 } }) as Scene["objects"][number],
);
const statue = a.objects.find((o) => o.asset)!;
statue.asset = modelKey;
a.settings = { ...a.settings, "lens-games": { ...defaultGamesSettings, lods: { [statue.id]: [lodKey] }, lodSources: { [statue.id]: modelKey } } };

const b: Scene = { ...structuredClone(a), revision: a.revision + 1 };
b.objects[0].position = { x: 2.5, y: 0.45, z: -2 };
b.objects[1].material = "mat_oak";
b.objects = b.objects.filter((o) => o.id !== statue.id);
b.objects.find((o) => o.id === "door")!.size.width = 1.4;
b.objects.push(object("lamp", { name: "Lamp", kind: "box", position: { x: 1, y: 2, z: 3 }, size: { width: 0.2, height: 0.4, depth: 0.2 } }) as Scene["objects"][number]);

const c: Scene = { ...structuredClone(b), revision: b.revision + 1 };
c.objects[0].position = { x: 3, y: 0.45, z: -2 };
c.objects[1].name = "Plinth from Blender";
c.objects.find((o) => o.id === "ramp")!.material = "mat_steel";

const box = { ...a.objects[1], parentId: null, position: { x: 0.5, y: 1, z: 0 }, size: { width: 1, height: 2, depth: 0.5 }, rotation: { x: 0, y: 0, z: 0 } };
const model = writeLayoutGlb({ ...a, objects: [box] });
const store: Record<string, Uint8Array> = { [modelKey]: model, [lodKey]: model };
const json = (name: string, value: unknown) => writeFileSync(join(out, name), JSON.stringify(value, null, 2));

for (const [label, scene, number] of [["A", a, 3], ["B", b, 4], ["C", c, 5]] as const) {
  const take = { ...saved.take, id: `take_synthetic_${label}`, number, name: `Take ${label}`, sceneRevision: scene.revision };
  json(`current-${label}.json`, scene);
  let layout: Uint8Array = new Uint8Array();
  for (const target of ["ue5", "unity6"]) {
    const env = {
      DB: { prepare: () => ({ bind: () => ({ first: async () => null }) }) },
      BUCKET: {
        head: async (key: string) => (store[key] ? { size: store[key].byteLength } : null),
        get: async (key: string) => (store[key] ? { arrayBuffer: async () => store[key].slice().buffer } : null),
      },
    };
    const ctx = { userId: "u", sceneId: scene.id, scene, options: { target, engineWriterProfile: 3 }, env } as unknown as ExportContext;
    const pack: Record<string, Uint8Array> = {}, rows = [];
    for (const id of ["glb-engine", "engine-collision", "engine-manifest", "engine-lods", "models"]) {
      const writer = contributor(id)!, extra = await writer.load?.(ctx);
      for (const file of writer.plan(scene, extra)) {
        const written = await writer.write(file.path, scene, extra, ctx);
        const bytes = typeof written === "string" ? strToU8(written) : new Uint8Array(written as ArrayBuffer);
        pack[file.path] = bytes;
        rows.push({ path: file.path, writer: id, bytes: bytes.byteLength, sha256: await sha256Hex(bytes), format: statedFormat(file.path, bytes), units: "metres", fidelity: "visual_only" as const });
      }
    }
    const receipt = packageReceiptSchema.parse({
      format: PACKAGE_RECEIPT_FORMAT, packageId: `exp_${target}_${label}`, sequence: 1, issuedAt: "2026-12-26T00:00:00.000Z",
      recipient: "Importer test", purpose: "Synthetic readback", receiver: null, requires: [],
      source: { sceneId: scene.id, revision: scene.revision, take: { id: take.id, number, name: take.name, sha256: await sha256Hex(canonicalJson(scene)) } },
      writer: { release: null, profile: 3, settingsSha256: await sha256Hex("{}") }, pack: "engine", target,
      units: "scene in metres, Y up; each file states its own", files: rows, limitations: ["Synthetic."],
      receiverResult: "not run", productionApproval: "not given",
    });
    writeFileSync(join(out, `engine-${target}-${label}.zip`), zip(pack));
    json(`engine-${target}-${label}.receipt.json`, { receipt, digest: await receiptDigest(receipt), revoked: null });
    layout = pack["engine/scene.glb"];
  }
  // Publish seals the bytes the engine export stored; it never renders them again.
  const rendered = await publishFrozenTake(take, scene);
  const { publication, files } = await publishFrozenTake(take, scene, { ...rendered.files, "engine/scene.glb": layout });
  writeFileSync(join(out, `take-${label}.zip`), zip({
    "publication.json": strToU8(JSON.stringify(publication, null, 2)), "receipt.json": strToU8("{}"),
    ...Object.fromEntries(Object.entries(files).map(([path, bytes]) => [`files/${path}`, bytes])),
  }));
}
console.log(`Wrote three takes and six engine packs to ${out}`);
