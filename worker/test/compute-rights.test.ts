import { expect, it, vi } from "vitest";
import { FixtureResearchGate, RIGHTS_SCHEMA } from "../../shared/corpus/compute-rights";
import { sha256Hex } from "../../shared/corpus/corpus";

const data = "repository-authored fixture dataset";
const weights = "opaque synthetic checkpoint, not model weights";
const bytes = (value: string) => new TextEncoder().encode(value);
const day = "2026-12-20";

async function catalog() {
  const artifacts = await Promise.all([["dataset", data], ["weights", weights]].map(async ([id, value]) => ({
    id, kind: id, digest: await sha256Hex(value), bytes: bytes(value).byteLength, rightsId: id + ":rights",
  })));
  return {
    artifacts,
    rights: artifacts.map(artifact => ({
      schema: RIGHTS_SCHEMA, id: artifact.rightsId, assetId: artifact.id, digest: artifact.digest,
      source: { origin: "authored-fixture", reference: "fixture://corpus/" + artifact.id },
      permission: { status: "granted", basis: "repository fixture", recordedBy: "test-author", recordedOn: day },
      licenseText: "Authored synthetic bytes, simulation use only.",
      approval: { authority: "synthetic-owner-fixture", reference: "fixture-approval",
        purpose: ["training", "evaluation", "inference"], approvedRecipes: ["ranker.infer:1", "toy.train:1"] },
    })),
    models: [{ id: "fixture-model:1", stage: "synthetic-fixture", weightsId: "weights",
      trainingDatasetIds: ["dataset"], codeDigest: "a".repeat(64), evaluationDigest: "b".repeat(64) }],
    recipes: [
      { id: "ranker.infer:1", purpose: "inference", modelId: "fixture-model:1", inputs: ["weights"] },
      { id: "toy.train:1", purpose: "training", inputs: ["dataset"] },
      { id: "other.train:1", purpose: "training", inputs: ["dataset"] },
    ],
  };
}

const lease = { id: "lease-1", nodeId: "node-a", recipeId: "ranker.infer:1",
  cap: { wallMs: 500, inputBytes: 1024, creditMicros: 0 } };
const reason = (code: string) => expect.objectContaining({ reason: code });

it("refuses missing, incomplete, ambiguous, or cross-recipe rights before the byte store is consulted", async () => {
  const fixture = await catalog();
  const load = vi.fn(async () => null);
  for (const rights of [[], [{ ...fixture.rights[0], licenseText: "" }, fixture.rights[1]],
    [...fixture.rights, { id: fixture.rights[0].id }]]) {
    const gate = new FixtureResearchGate({ ...fixture, rights }, load, () => 0);
    expect(() => gate.admit(lease)).toThrow(reason("rights-incomplete"));
    expect(() => gate.admit({ ...lease, recipeId: "toy.train:1" })).toThrow(reason("rights-incomplete"));
  }
  const gate = new FixtureResearchGate(fixture, load, () => 0);
  expect(() => gate.admit({ ...lease, recipeId: "other.train:1" })).toThrow(reason("recipe-not-permitted"));
  expect(() => gate.admit({ ...lease, cap: { wallMs: 5, inputBytes: 2, creditMicros: 0 } })).toThrow(reason("input-cap-exceeded"));
  expect(() => gate.admit({ ...lease, cap: undefined })).toThrow(reason("invalid-fixture-lease"));
  expect(load).not.toHaveBeenCalled();
});

it("rejects a customer dataset at the admission boundary, even with a locally supplied consent reference", async () => {
  const fixture = await catalog();
  fixture.rights[0].source.origin = "customer-project";
  const unapproved = new FixtureResearchGate(fixture, async () => null, () => 0);
  expect(() => unapproved.admit({ ...lease, recipeId: "toy.train:1" })).toThrow(reason("customer-training-not-permitted"));
  Object.assign(fixture.rights[0].approval, { customerTrainingConsent: "fixture-consent" });
  const withConsent = new FixtureResearchGate(fixture, async () => null, () => 0);
  expect(() => withConsent.admit({ ...lease, recipeId: "toy.train:1" })).toThrow(reason("ingest-not-approved"));
});

it("checks node, input, deadline and actual bytes; does not deliver a dataset through a model lineage reference", async () => {
  const fixture = await catalog();
  const load = vi.fn(async () => bytes(weights));
  let at = 30;
  const gate = new FixtureResearchGate(fixture, load, () => at);
  expect(gate.admit(lease)).toMatchObject({ expiresMs: 530 });
  await expect(gate.read(lease.id, "node-b", "weights")).rejects.toMatchObject(reason("lease-unavailable"));
  await expect(gate.read(lease.id, "node-a", "dataset")).rejects.toMatchObject(reason("lease-unavailable"));
  expect(load).not.toHaveBeenCalled();
  await expect(gate.read(lease.id, "node-a", "weights")).resolves.toEqual(bytes(weights));
  load.mockResolvedValueOnce(bytes("x".repeat(weights.length)));
  await expect(gate.read(lease.id, "node-a", "weights")).rejects.toMatchObject(reason("artifact-mismatch"));
  at = 530;
  await expect(gate.read(lease.id, "node-a", "weights")).rejects.toMatchObject(reason("lease-unavailable"));
});

it("withdrawal invalidates an active derived-model lease even while the private read is in flight", async () => {
  const fixture = await catalog();
  let finish: (data: Uint8Array) => void = () => {};
  const load = vi.fn(() => new Promise<Uint8Array>(resolve => { finish = resolve; }));
  const gate = new FixtureResearchGate(fixture, load, () => 0);
  gate.admit(lease);
  gate.admit({ ...lease, id: "lease-2", recipeId: "toy.train:1" });
  const pending = gate.read(lease.id, lease.nodeId, "weights");
  expect(gate.withdraw("dataset:rights")).toEqual({ rightsId: "dataset:rights", affectedLeases: ["lease-1", "lease-2"] });
  finish(bytes(weights));
  await expect(pending).rejects.toMatchObject(reason("lease-unavailable"));
  await expect(gate.read(lease.id, lease.nodeId, "weights")).rejects.toMatchObject(reason("lease-unavailable"));
  expect(() => gate.admit({ ...lease, id: "lease-3" })).toThrow(reason("rights-withdrawn"));
  expect(load).toHaveBeenCalledTimes(1);
});
