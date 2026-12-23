import { z } from "zod";
import { buildManifest, canonical, sha256Hex } from "./corpus";
import type { Example } from "./example";

const fingerprint = z.string().regex(/^[0-9a-f]{64}$/);
const id = z.string().regex(/^[a-z0-9][a-z0-9._:-]{0,99}$/);

const requestSchema = z.object({
  schema: z.literal("scenographist.corpus-withdrawal-request/v1"),
  priorManifestDigest: fingerprint,
  seed: z.string(),
  heldOutFamilies: z.array(id),
  previouslyWithdrawn: z.array(fingerprint),
  withdrawn: z.array(fingerprint).min(1),
  checkpoints: z.array(z.object({
    id,
    trainingEntries: z.array(id),
    parents: z.array(id),
  }).strict()),
}).strict();

/**
 * Rebuild an archived input snapshot, then apply cumulative withdrawals.
 * Checkpoint training entry IDs are scoped to the verified prior manifest.
 * A parent link can represent a fine-tune or another derivative checkpoint.
 */
export async function applyCorpusWithdrawal(examples: Example[], input: unknown) {
  const request = requestSchema.parse(input);
  const { seed, heldOutFamilies, previouslyWithdrawn, withdrawn, checkpoints } = request;
  const prior = await buildManifest(examples, seed, previouslyWithdrawn, heldOutFamilies);
  if (prior.digest !== request.priorManifestDigest) throw new Error("Prior corpus manifest digest does not match input snapshot");

  const revoked = Array.from(new Set([...previouslyWithdrawn, ...withdrawn])).sort();
  const manifest = await buildManifest(examples, seed, revoked, heldOutFamilies);
  const priorIds = new Set(prior.entries.map((entry) => entry.id));
  const removedEntries = manifest.excluded.filter((entry) => priorIds.has(entry.id));
  const removedIds = new Set(removedEntries.map((entry) => entry.id));
  const training = new Set(prior.entries.filter((entry) => entry.split === "train" && entry.trainingEligible)
    .map((entry) => entry.id));

  const inventory = new Set(checkpoints.map((checkpoint) => checkpoint.id));
  if (inventory.size !== checkpoints.length) throw new Error("Duplicate checkpoint ID");
  const affected = new Set<string>();
  const remaining = new Map<string, number>();
  const children = new Map<string, string[]>();
  const ready: string[] = [];
  for (const checkpoint of checkpoints) {
    const parents = new Set(checkpoint.parents);
    if (parents.size !== checkpoint.parents.length || checkpoint.parents.some((parent) => !inventory.has(parent))) {
      throw new Error(`Invalid parent lineage for checkpoint ${checkpoint.id}`);
    }
    if (checkpoint.trainingEntries.some((entry) => !training.has(entry))) {
      throw new Error(`Checkpoint ${checkpoint.id} lists an entry outside the prior eligible training split`);
    }
    if (checkpoint.trainingEntries.some((entry) => removedIds.has(entry))) affected.add(checkpoint.id);
    remaining.set(checkpoint.id, parents.size);
    if (!parents.size) ready.push(checkpoint.id);
    for (const parent of Array.from(parents)) {
      const descendants = children.get(parent) ?? [];
      descendants.push(checkpoint.id);
      children.set(parent, descendants);
    }
  }
  for (const parent of ready) {
    for (const child of children.get(parent) ?? []) {
      if (affected.has(parent)) affected.add(child);
      const pending = remaining.get(child)! - 1;
      remaining.set(child, pending);
      if (!pending) ready.push(child);
    }
  }
  if (ready.length !== checkpoints.length) throw new Error("Checkpoint lineage contains a cycle");

  const report = {
    schema: "scenographist.corpus-withdrawal-report/v1" as const,
    priorManifestDigest: prior.digest,
    nextManifestDigest: manifest.digest,
    withdrawnFingerprints: revoked,
    removedEntries,
    checkpointsReviewed: inventory.size,
    affectedCheckpoints: checkpoints.filter((checkpoint) => affected.has(checkpoint.id))
      .map((checkpoint) => ({
        id: checkpoint.id,
        withdrawnTrainingEntries: Array.from(new Set(checkpoint.trainingEntries.filter((entry) => removedIds.has(entry)))).sort(),
        affectedParents: checkpoint.parents.filter((parent) => affected.has(parent)).sort(),
      })).sort((a, b) => a.id.localeCompare(b.id)),
  };
  return { manifest, report: { ...report, digest: await sha256Hex(canonical(report)) } };
}
