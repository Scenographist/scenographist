/**
 * Corpus manifest (#375 M2): deterministic family splits, bounded native
 * variants, revocation and a reproducible digest. No training, no download,
 * no model call: this only decides which examples may be used and where.
 *
 * - Splits are assigned per family before any variant exists, from SHA-256 of
 *   (seed, group key). Families that share a source fingerprint form one group,
 *   so a source never appears in two splits.
 * - Variants are generated with native scene operations (move, resize) and
 *   kept only if validateScene and the example's hard constraints still pass.
 *   A variant carries its parent's family and therefore its parent's split.
 * - A revoked source (by fingerprint) removes every example that cites it and
 *   every variant or borrowed recipe descended from one.
 */
import {
  applyRecipeOps,
  checkExample,
  constraintFailures,
  exampleSchema,
  permits,
  sceneOf,
  trainingEligible,
  type Example,
  type Recipe,
} from "./example";
import { validateScene, type SceneOp } from "../scene";

export const MANIFEST_SCHEMA = "scenographist.corpus-manifest/v1" as const;
/** Version of the authored dataset these manifests describe; bump when an authored example changes. */
export const DATASET_VERSION = "corpus-2026-12-12.1";
export const GENERATOR_VERSION = "native-variants/1";
export type Split = "train" | "validation" | "test";

export async function sha256Hex(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
/** JSON with object keys sorted, so equal data always hashes the same. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value as object)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

/** 70 / 15 / 15 by the first 32 bits of SHA-256(seed:key). */
export async function splitOf(key: string, seed: string): Promise<Split> {
  const u = parseInt((await sha256Hex(`${seed}:${key}`)).slice(0, 8), 16) / 2 ** 32;
  return u < 0.7 ? "train" : u < 0.85 ? "validation" : "test";
}

/** Group key per family: families sharing any source fingerprint get the same key (the smallest family id). */
export function familyGroups(examples: Example[]): Map<string, string> {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    while (parent.get(x) !== x) x = parent.get(x)!;
    return x;
  };
  const union = (a: string, b: string) => {
    const [ra, rb] = [find(a), find(b)];
    if (ra !== rb) ra < rb ? parent.set(rb, ra) : parent.set(ra, rb);
  };
  for (const e of examples) {
    parent.set(e.familyId, parent.get(e.familyId) ?? e.familyId);
    for (const f of e.derivedFrom) parent.set(f, parent.get(f) ?? f);
  }
  // A recipe that borrows from another family shares that family's split.
  for (const e of examples) for (const f of e.derivedFrom) union(e.familyId, f);
  const owner = new Map<string, string>();
  for (const e of examples)
    for (const r of e.references) {
      const seen = owner.get(r.fingerprint);
      if (seen) union(seen, e.familyId);
      else owner.set(r.fingerprint, e.familyId);
    }
  return new Map(Array.from(parent.keys(), (f) => [f, find(f)]));
}

/** Small seeded PRNG (mulberry32) so a seed always gives the same variants. */
function prng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const round = (v: number) => Math.round(v * 1000) / 1000;

export interface VariantBounds {
  /** Largest move of an unlocked object along x or z, metres. */
  maxShift: number;
  /** Largest relative size change of an unlocked object, e.g. 0.1 for ±10%. */
  maxScale: number;
  attempts: number;
}
export const DEFAULT_VARIANT_BOUNDS: VariantBounds = { maxShift: 0.5, maxScale: 0.1, attempts: 20 };

/**
 * Up to `count` variants of the example's latest revision. Each is a list of
 * native move/resize operations on unlocked, non-camera objects; a candidate
 * that breaks validateScene or a hard constraint is dropped, never repaired.
 */
export function generateVariants(example: Example, count: number, seed: number, bounds = DEFAULT_VARIANT_BOUNDS): Example[] {
  // Deriving variants is a use of the sources: every reference must allow it.
  if (!permits(example, "variants")) return [];
  const base = example.revisions[example.revisions.length - 1];
  const rand = prng(seed);
  const out: Example[] = [];
  for (let attempt = 0; attempt < bounds.attempts && out.length < count; attempt++) {
    const ops: SceneOp[] = [];
    for (const o of base.recipe.objects) {
      if (o.locked || o.kind === "camera" || o.parentId) continue;
      ops.push({
        type: "move",
        id: o.id,
        position: { x: round(o.position.x + (rand() * 2 - 1) * bounds.maxShift), y: o.position.y, z: round(o.position.z + (rand() * 2 - 1) * bounds.maxShift) },
      });
      const k = 1 + (rand() * 2 - 1) * bounds.maxScale;
      // Height is kept so elevation (position.y) stays consistent.
      ops.push({ type: "resize", id: o.id, size: { width: round(o.size.width * k), depth: round(o.size.depth * k), height: o.size.height } });
    }
    let recipe: Recipe;
    try {
      recipe = applyRecipeOps(base.recipe, ops);
    } catch {
      continue;
    }
    if (validateScene(sceneOf(recipe)).length || constraintFailures(recipe, example.constraints).length) continue;
    const n = out.length + 1;
    out.push(
      exampleSchema.parse({
        ...example,
        id: `${example.id}.v${n}`,
        parentId: example.id,
        synthetic: true,
        revisions: [{ id: "r0", parent: null, recipe }],
        // Judgments, edits, outcomes and checks belong to the authored revisions; none transfer to a variant.
        edits: [],
        outcomes: [],
        reviews: [],
        checks: [],
        measurements: example.measurements.map((m) => (m.provenance === "unmeasured" ? m : { ...m, provenance: "estimated" as const, span: null })),
      }),
    );
  }
  return out;
}

export interface ManifestEntry {
  id: string;
  familyId: string;
  parentId: string | null;
  domain: Example["domain"];
  split: Split;
  trainingEligible: boolean;
  digest: string;
}
export interface ManifestCounts {
  split: Record<Split, number>;
  domain: Record<string, number>;
  variants: number;
  trainingEligible: number;
  excluded: number;
}
export interface Manifest {
  schema: typeof MANIFEST_SCHEMA;
  dataset: string;
  seed: string;
  generator: string;
  entries: ManifestEntry[];
  excluded: { id: string; reason: string }[];
  counts: ManifestCounts;
  digest: string;
}

/** Ancestor depth through parentId, so parents are always handled before their variants. */
function depthOf(byId: Map<string, unknown>, raw: unknown): number {
  let depth = 0, cur = raw as { parentId?: unknown } | undefined;
  const seen = new Set<unknown>();
  while (cur && typeof cur.parentId === "string" && !seen.has(cur.parentId) && depth < 64) {
    seen.add(cur.parentId);
    depth++;
    cur = byId.get(cur.parentId) as { parentId?: unknown } | undefined;
  }
  return depth;
}

function withdrawnRecipes(examples: Example[], revoked: Set<string>) {
  const byBorrowedFamily = new Map<string, Example[]>();
  const withdrawn = new Map<string, string>();
  const families = new Set<string>();
  for (const example of examples) {
    for (const ref of example.references) {
      if (ref.permission.status === "revoked") revoked.add(ref.fingerprint);
    }
    for (const family of example.derivedFrom) {
      const borrowers = byBorrowedFamily.get(family) ?? [];
      borrowers.push(example);
      byBorrowedFamily.set(family, borrowers);
    }
  }
  for (const example of examples) {
    if (example.references.some((ref) => revoked.has(ref.fingerprint))) {
      withdrawn.set(example.id, "cites a revoked source");
      families.add(example.familyId);
    }
  }
  // A borrowed recipe identifies its source family, so withdrawal follows
  // that dependency even when the borrower has different source references.
  // Walk a growing list so a newly withdrawn borrower family is visited too.
  const pendingFamilies = Array.from(families);
  for (let i = 0; i < pendingFamilies.length; i++) {
    const family = pendingFamilies[i]!;
    for (const borrower of byBorrowedFamily.get(family) ?? []) {
      if (!withdrawn.has(borrower.id)) withdrawn.set(borrower.id, `borrows from withdrawn family ${family}`);
      if (!families.has(borrower.familyId)) {
        families.add(borrower.familyId);
        pendingFamilies.push(borrower.familyId);
      }
    }
  }
  return withdrawn;
}

/**
 * Build a manifest. Examples with problems or revoked sources are excluded
 * with their reason, and so is every descendant of an excluded example. An
 * example whose split group contains a held-out family is excluded, so no
 * held-out family can reach a corpus split through a shared source or a
 * borrowed recipe. The result does not depend on the order of `examples`.
 */
export async function buildManifest(
  examples: Example[],
  seed: string,
  revokedFingerprints: Iterable<string> = [],
  heldOutFamilies: Iterable<string> = [],
): Promise<Manifest> {
  const revoked = new Set(revokedFingerprints), heldOut = new Set(heldOutFamilies);
  const idOf = (raw: unknown) => String((raw as { id?: unknown } | null)?.id ?? "missing-id");
  const byId = new Map<string, unknown>();
  for (const raw of examples) {
    const id = idOf(raw);
    if (byId.has(id)) throw new Error("Duplicate corpus example id");
    byId.set(id, raw);
  }
  const ordered = [...examples]
    .sort((a, b) => depthOf(byId, a) - depthOf(byId, b) || idOf(a).localeCompare(idOf(b)))
    .map((raw) => ({ id: idOf(raw), ...checkExample(raw) }));
  const withdrawn = withdrawnRecipes(ordered.flatMap(({ example }) => example ? [example] : []), revoked);
  const excluded: Manifest["excluded"] = [];
  const out = new Set<string>();
  const kept: Example[] = [];
  const keptById = new Map<string, Example>();
  const canTrain = new Map<string, boolean>();
  for (const { id, example, problems } of ordered) {
    let reason: string | null = problems[0] ?? null;
    if (!reason && example!.parentId && out.has(example!.parentId)) reason = `descends from excluded ${example!.parentId}`;
    if (!reason) reason = withdrawn.get(id) ?? null;
    const parent = example?.parentId ? keptById.get(example.parentId) : undefined;
    if (!reason && example!.parentId && !parent) reason = `parent ${example!.parentId} is not in the manifest`;
    if (!reason && parent && parent.familyId !== example!.familyId) reason = "variant family differs from its parent";
    if (reason) {
      out.add(id);
      excluded.push({ id, reason });
    } else {
      kept.push(example!);
      keptById.set(id, example!);
      canTrain.set(id, trainingEligible(example!) && (!parent || canTrain.get(parent.id) === true));
    }
  }
  // Keep withdrawn links when assigning groups. Removing a source must not
  // admit material that was connected to a held-out family through that source.
  const withdrawnLinks = ordered.flatMap(({ id, example }) => example && withdrawn.has(id) ? [example] : []);
  const groups = familyGroups([...kept, ...withdrawnLinks]);
  const heldOutGroup = new Map<string, string>();
  for (const f of Array.from(heldOut).sort()) {
    const g = groups.get(f);
    if (g && !heldOutGroup.has(g)) heldOutGroup.set(g, f);
  }
  const final: Example[] = [];
  for (const e of kept) {
    const f = heldOutGroup.get(groups.get(e.familyId)!);
    if (f) excluded.push({ id: e.id, reason: `shares a split group with held-out family ${f}` });
    else final.push(e);
  }
  const splitByGroup = new Map<string, Split>();
  for (const g of Array.from(new Set(final.map((e) => groups.get(e.familyId)!)))) splitByGroup.set(g, await splitOf(g, seed));
  const entries: ManifestEntry[] = [];
  for (const e of final)
    entries.push({
      id: e.id,
      familyId: e.familyId,
      parentId: e.parentId,
      domain: e.domain,
      split: splitByGroup.get(groups.get(e.familyId)!)!,
      trainingEligible: canTrain.get(e.id) === true,
      digest: await sha256Hex(canonical(e)),
    });
  entries.sort((a, b) => a.id.localeCompare(b.id));
  excluded.sort((a, b) => a.id.localeCompare(b.id));
  const counts: ManifestCounts = { split: { train: 0, validation: 0, test: 0 }, domain: {}, variants: 0, trainingEligible: 0, excluded: excluded.length };
  for (const e of entries) {
    counts.split[e.split]++;
    counts.domain[e.domain] = (counts.domain[e.domain] ?? 0) + 1;
    if (e.parentId) counts.variants++;
    if (e.trainingEligible) counts.trainingEligible++;
  }
  const body = { schema: MANIFEST_SCHEMA, dataset: DATASET_VERSION, seed, generator: GENERATOR_VERSION, entries, excluded, counts };
  return { ...body, digest: await sha256Hex(canonical(body)) };
}
