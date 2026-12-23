/**
 * Dataset conformance for the experiential corpus (#375, Dec 12 items 21–30).
 * Synthetic, authored examples only: no download, no training, no model.
 */
import { describe, expect, it } from "vitest";
import {
  authoredExamples,
  exhibitBlockedRoute,
  filmPinnedSources,
  PINNED_FILM_SOURCES,
  venueMissingClearance,
  venueUnknownClearance,
} from "../../evals/corpus/examples";
import { heldOutBriefs } from "../../evals/corpus/heldout";
import {
  checkExample,
  constraintFailures,
  exampleSchema,
  permissionScopes,
  permits,
  trainingEligible,
  unknownConstraints,
  type Example,
  type ExampleInput,
} from "../../shared/corpus/example";
import { buildManifest, DATASET_VERSION, generateVariants, MANIFEST_SCHEMA, sha256Hex } from "../../shared/corpus/corpus";
import { applyCorpusWithdrawal } from "../../shared/corpus/withdrawal";

const SEED = "corpus-conformance-1";
const parse = (e: ExampleInput) => exampleSchema.parse(e);
const all = () => authoredExamples.map(parse);
const clone = <T,>(v: T): T => structuredClone(v);
const heldOutFamilies = () => Array.from(new Set(heldOutBriefs.map((b) => b.familyId)));
const recipe = (e: Example, rev: string) => e.revisions.find((r) => r.id === rev)!.recipe;

describe("authored fixtures (items 22–24)", () => {
  it("22: an original exhibition whose route is blocked in r0 and cleared by the recorded edit", () => {
    const e = parse(exhibitBlockedRoute);
    expect(checkExample(exhibitBlockedRoute).problems).toEqual([]);
    expect(constraintFailures(recipe(e, "r0"), e.constraints).map((f) => f.message)).toEqual([
      "plinth and partition-north are 0.10 m apart; 1 m needed",
      "plinth and partition-south are 0.10 m apart; 1 m needed",
    ]);
    expect(constraintFailures(recipe(e, "r1"), e.constraints)).toEqual([]);
    // The partition is locked and the edit moves only the plinth.
    expect(e.edits[0].ops).toEqual([{ type: "move", id: "plinth", position: { x: 3, y: 0.6, z: 2 } }]);
    for (const id of ["partition-north", "partition-south"])
      expect(recipe(e, "r1").objects.find((o) => o.id === id)).toEqual(recipe(e, "r0").objects.find((o) => o.id === id));
    // The recorded checks agree with the computed ones.
    expect(e.checks.map((c) => c.passed)).toEqual([false, true]);
  });

  it("23: an original film fixture whose source identities are pinned and re-derivable", async () => {
    const e = parse(filmPinnedSources);
    for (const [name, digest] of Object.entries(PINNED_FILM_SOURCES)) expect(await sha256Hex(`authored:${name}`)).toBe(digest);
    expect(e.references.map((r) => r.fingerprint)).toEqual(Object.values(PINNED_FILM_SOURCES));
    // A changed fingerprint is a different source: the manifest digest moves with it.
    const moved = clone(filmPinnedSources);
    moved.references![0].fingerprint = await sha256Hex("authored:stairwell-elevation-2");
    const [a, b] = [await buildManifest([e], SEED), await buildManifest([parse(moved)], SEED)];
    expect(a.entries[0].digest).not.toBe(b.entries[0].digest);
    expect(e.references.every((r) => /^[0-9a-f]{64}$/.test(r.fingerprint))).toBe(true);
  });

  it("24: a venue whose required clearance is unknown is reported as unknown, never as passed or failed", () => {
    const e = parse(venueUnknownClearance);
    expect(checkExample(venueUnknownClearance).problems).toEqual([]);
    expect(unknownConstraints(e.constraints)).toEqual([{ kind: "min-clearance", between: ["truss-tower", "fire-exit"], metres: null }]);
    expect(constraintFailures(recipe(e, "r0"), e.constraints)).toEqual([]);
    // Moving the tower into the exit still cannot pass a requirement nobody set.
    const touching = clone(e);
    recipe(touching, "r0").objects.find((o) => o.id === "truss-tower")!.position.x = 10.6;
    expect(constraintFailures(recipe(touching, "r0"), touching.constraints)).toEqual([]);
    expect(unknownConstraints(touching.constraints)).toHaveLength(1);
    expect(e.measurements.find((m) => m.axis === "clearance")).toMatchObject({ value: null, provenance: "unmeasured" });
    // Zero is not a stand-in for unknown.
    const zero = clone(venueUnknownClearance);
    (zero.constraints![0] as { metres: number | null }).metres = 0;
    expect(checkExample(zero).example).toBeNull();
  });
});

describe("permission scope (item 25)", () => {
  it("records a non-empty scope on every reference of every authored input", () => {
    for (const e of all())
      for (const r of e.references) {
        expect(r.permission.scope.length).toBeGreaterThan(0);
        for (const s of r.permission.scope) expect(permissionScopes).toContain(s);
      }
    const missing = clone(venueMissingClearance) as ExampleInput;
    delete (missing.references![0].permission as Partial<{ scope: unknown }>).scope;
    expect(checkExample(missing).example).toBeNull();
    const empty = clone(venueMissingClearance);
    empty.references![0].permission.scope = [];
    expect(checkExample(empty).example).toBeNull();
  });

  it("a source scoped to evaluation keeps the example out of training and out of variant generation", () => {
    const e = parse(filmPinnedSources);
    expect(permits(e, "evaluation")).toBe(true);
    expect(trainingEligible(e)).toBe(false);
    expect(generateVariants(e, 3, 42)).toEqual([]);
    const widened = clone(filmPinnedSources);
    widened.references![1].permission.scope = ["evaluation", "variants", "training"];
    expect(trainingEligible(parse(widened))).toBe(true);
    expect(generateVariants(parse(widened), 3, 42).length).toBeGreaterThan(0);
  });

  it("training needs the scope even for authored work with full privacy clearance", () => {
    const e = clone(venueMissingClearance);
    e.references![0].permission.scope = ["evaluation", "variants"];
    expect(trainingEligible(parse(e))).toBe(false);
    expect(generateVariants(parse(e), 2, 7).length).toBeGreaterThan(0);
  });
});

describe("held-out isolation (item 26)", () => {
  it("excludes a mixed recipe that borrows from a held-out family, and everything in its split group", async () => {
    const held = heldOutFamilies();
    expect(held.length).toBeGreaterThan(0);
    const mixed = parse({ ...clone(venueMissingClearance), derivedFrom: [held[0]] });
    const sibling = parse({ ...clone(filmPinnedSources), derivedFrom: [mixed.familyId] });
    const plain = parse(exhibitBlockedRoute);
    const variants = generateVariants(mixed, 2, 7);
    const m = await buildManifest([mixed, sibling, plain, ...variants], SEED, [], held);
    const ids = m.entries.map((e) => e.id);
    expect(ids).toEqual(["exhibit-salle-blocked"]);
    expect(m.excluded).toEqual(
      expect.arrayContaining([
        { id: "venue-studio-theatre", reason: `shares a split group with held-out family ${held[0]}` },
        { id: "film-stairwell-chase", reason: `shares a split group with held-out family ${held[0]}` },
      ]),
    );
    for (const v of variants) expect(m.excluded.map((x) => x.id)).toContain(v.id);
    // No manifest entry ever carries a held-out family id.
    for (const e of m.entries) expect(held).not.toContain(e.familyId);
  });

  it("the authored corpus shares no family or source with the held-out set", async () => {
    const m = await buildManifest(all(), SEED, [], heldOutFamilies());
    expect(m.excluded).toEqual([]);
    expect(m.entries).toHaveLength(authoredExamples.length);
  });
});

describe("rights withdrawal (item 27)", () => {
  for (const status of ["revoked", "unresolved"] as const)
    it(`a parent whose permission becomes ${status} takes every dependent variant with it`, async () => {
      const parents = all();
      const variants = parents.flatMap((e) => generateVariants(e, 2, 7));
      const changed = parents.map((p) => (p.id === "exhibit-salle-blocked" ? { ...p, references: p.references.map((r) => ({ ...r, permission: { ...r.permission, status } })) } : p));
      const m = await buildManifest([...changed, ...variants], SEED);
      const dependents = variants.filter((v) => v.parentId === "exhibit-salle-blocked").map((v) => v.id);
      expect(dependents.length).toBe(2);
      expect(m.excluded.find((x) => x.id === "exhibit-salle-blocked")?.reason).toBe(`Reference salle-plan permission is ${status}`);
      for (const id of dependents) expect(m.excluded).toContainEqual({ id, reason: "descends from excluded exhibit-salle-blocked" });
      expect(m.entries.some((e) => e.familyId === "fam-salle-marees")).toBe(false);
      // Other families are untouched.
      expect(m.entries.filter((e) => e.familyId === "fam-tide-room")).toHaveLength(3);
    });
});

describe("Unicode source offsets (item 28)", () => {
  it("round-trips UTF-16 spans after a surrogate pair and an accented character", () => {
    const e = parse(exhibitBlockedRoute);
    expect(e.brief.codePointAt(0)).toBe(0x1f30a); // starts with a surrogate pair
    const texts = e.measurements.filter((m) => m.span).map((m) => e.brief.slice(m.span!.start, m.span!.end));
    expect(texts).toEqual(["12 m", "8 m gallery", "1 m clear"]);
    // JSON round trip keeps the same offsets and text.
    const again = parse(JSON.parse(JSON.stringify(e)));
    expect(again.measurements.map((m) => m.span)).toEqual(e.measurements.map((m) => m.span));
    // Code point offsets would land one short: the pair counts as two UTF-16 units.
    const first = e.measurements[0].span!;
    expect(Array.from(e.brief).slice(first.start, first.end).join("")).not.toBe("12 m");
  });

  it("refuses a span that splits the pair, runs past the brief, is reversed, misstates the value or is not from the brief", () => {
    const at = (span: { start: number; end: number } | null, patch: Record<string, unknown> = {}) => {
      const e = clone(exhibitBlockedRoute);
      e.measurements[0] = { ...e.measurements[0], span, ...patch };
      return checkExample(e).problems;
    };
    expect(at({ start: 1, end: 6 })).toContain("Measurement bounds width span splits a character");
    expect(at({ start: 0, end: 9999 })).toContain("Measurement bounds width span runs past the end of the brief");
    expect(at({ start: 8, end: 4 })).toContain("Measurement bounds width span is empty or reversed");
    expect(at(exhibitBlockedRoute.measurements[1].span!)).toContain("Measurement bounds width span does not state 12 m");
    expect(at(exhibitBlockedRoute.measurements[0].span!, { provenance: "drawing", referenceId: "salle-plan" })).toContain(
      "Measurement bounds width span has a brief span but is not from the brief",
    );
  });

  it("variants drop spans along with brief provenance", () => {
    for (const v of generateVariants(parse(exhibitBlockedRoute), 2, 7)) {
      expect(v.measurements.every((m) => m.span === null)).toBe(true);
      expect(checkExample(v).problems).toEqual([]);
    }
  });
});

describe("reproducibility and reporting (items 29–30)", () => {
  const shuffle = <T,>(xs: T[], seed: number) => {
    const out = [...xs];
    for (let i = out.length - 1; i > 0; i--) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      const j = seed % (i + 1);
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  };

  it("29: the manifest is identical for any row order, variants before parents included", async () => {
    const parents = all();
    const rows = [...parents, ...parents.flatMap((e) => generateVariants(e, 2, 7))];
    const base = await buildManifest(rows, SEED, [], heldOutFamilies());
    expect(base.excluded).toEqual([]);
    for (const s of [1, 2, 3, 4, 5]) expect(await buildManifest(shuffle(rows, s), SEED, [], heldOutFamilies())).toEqual(base);
    expect(await buildManifest([...rows].reverse(), SEED, [], heldOutFamilies())).toEqual(base);
  });

  it("30: reports the dataset version and split, domain, variant and training counts", async () => {
    const parents = all();
    const rows = [...parents, ...parents.flatMap((e) => generateVariants(e, 2, 7))];
    const m = await buildManifest(rows, SEED, [], heldOutFamilies());
    expect(m).toMatchObject({ schema: MANIFEST_SCHEMA, dataset: DATASET_VERSION });
    expect(DATASET_VERSION).toBe("corpus-2026-12-12.1");
    const { split, domain, variants, trainingEligible: eligible, excluded } = m.counts;
    expect(split.train + split.validation + split.test).toBe(m.entries.length);
    for (const s of ["train", "validation", "test"] as const) expect(split[s]).toBe(m.entries.filter((e) => e.split === s).length);
    expect(domain).toEqual({ exhibit: 6, film: 4, venue: 6 }); // stairwell has no variants: its shot list is evaluation-only
    expect(variants).toBe(10);
    expect(eligible).toBe(m.entries.filter((e) => e.trainingEligible).length);
    expect(eligible).toBe(15);
    expect(excluded).toBe(0);
  });
});

describe("variant rights at manifest admission", () => {
  it("refuses duplicate IDs, orphan variants and cross-family variants", async () => {
    const parent = parse(venueMissingClearance);
    const [variant] = generateVariants(parent, 1, 42);
    await expect(buildManifest([parent, parent], SEED)).rejects.toThrow("Duplicate corpus example id");
    expect((await buildManifest([variant], SEED)).excluded).toEqual([
      { id: variant.id, reason: `parent ${parent.id} is not in the manifest` },
    ]);
    expect((await buildManifest([parent, { ...variant, familyId: "unrelated-family" }], SEED)).excluded).toEqual([
      { id: variant.id, reason: "variant family differs from its parent" },
    ]);
  });

  it("keeps a variant with widened rights out of training when its parent excludes training", async () => {
    const parent = parse(venueMissingClearance);
    const [variant] = generateVariants(parent, 1, 42);
    expect(trainingEligible(variant)).toBe(true);
    const revised = clone(parent);
    revised.references[0].permission.scope = ["evaluation", "variants"];
    const result = await buildManifest([variant, revised], SEED);
    expect(result.excluded).toEqual([]);
    expect(result.entries.find((entry) => entry.id === variant.id)?.trainingEligible).toBe(false);
  });
});

describe("source withdrawal and checkpoint impact", () => {
  const source = parse(venueMissingClearance);
  const borrower = parse({ ...clone(exhibitBlockedRoute), derivedFrom: [source.familyId] });
  const downstream = parse({ ...clone(filmPinnedSources), derivedFrom: [borrower.familyId] });
  const variant = generateVariants(borrower, 1, 7)[0];
  const independent = parse(venueUnknownClearance);
  const examples = [source, borrower, downstream, variant, independent];
  const fingerprint = source.references[0].fingerprint;

  async function snapshot() {
    const seed = "withdrawal-test-1";
    const prior = await buildManifest(examples, seed);
    expect(prior.entries.find((entry) => entry.id === borrower.id)).toMatchObject({ split: "train", trainingEligible: true });
    return {
      schema: "scenographist.corpus-withdrawal-request/v1",
      priorManifestDigest: prior.digest,
      seed, heldOutFamilies: [], previouslyWithdrawn: [], withdrawn: [fingerprint],
      checkpoints: [
        { id: "independent", trainingEntries: [], parents: [] },
        { id: "fine-tune", trainingEntries: [], parents: ["base"] },
        { id: "base", trainingEntries: [borrower.id], parents: [] },
      ],
    };
  }

  it("removes transitive borrowers and variants and reports affected checkpoint lineage", async () => {
    const request = await snapshot();
    const { manifest, report } = await applyCorpusWithdrawal(examples, request);
    expect(manifest.entries.map((entry) => entry.id)).toEqual([independent.id]);
    expect(report).toMatchObject({
      priorManifestDigest: request.priorManifestDigest,
      nextManifestDigest: manifest.digest,
      withdrawnFingerprints: [fingerprint],
      checkpointsReviewed: 3,
      affectedCheckpoints: [
        { id: "base", withdrawnTrainingEntries: [borrower.id], affectedParents: [] },
        { id: "fine-tune", withdrawnTrainingEntries: [], affectedParents: ["base"] },
      ],
    });
    expect(new Set(report.removedEntries.map((entry) => entry.id))).toEqual(new Set([source.id, borrower.id, variant.id, downstream.id]));
    expect(await applyCorpusWithdrawal([...examples].reverse(), { ...request, checkpoints: [...request.checkpoints].reverse() }))
      .toEqual({ manifest, report });
  });

  it("carries the previous withdrawal into a second snapshot", async () => {
    const request = await snapshot();
    const first = await applyCorpusWithdrawal(examples, request);
    const next = await applyCorpusWithdrawal(examples, {
      ...request, priorManifestDigest: first.manifest.digest, previouslyWithdrawn: [fingerprint],
      withdrawn: [independent.references[0].fingerprint], checkpoints: [],
    });
    expect(next.manifest.entries).toEqual([]);
    expect(next.report.removedEntries.map((entry) => entry.id)).toEqual([independent.id]);
    expect(next.report.withdrawnFingerprints).toHaveLength(2);
  });

  it("treats permission revocation as source-wide even if another example still records a grant", async () => {
    const revoked = clone(source);
    revoked.references[0].permission.status = "revoked";
    const staleGrant = clone(independent);
    staleGrant.references.push(source.references[0]);
    const manifest = await buildManifest([revoked, staleGrant, borrower], SEED);
    expect(manifest.entries).toEqual([]);
    expect(manifest.excluded).toContainEqual({ id: staleGrant.id, reason: "cites a revoked source" });
    expect(manifest.excluded).toContainEqual({ id: borrower.id, reason: `borrows from withdrawn family ${source.familyId}` });
  });

  it("keeps a held-out connection through a withdrawn source", async () => {
    const bridge = clone(source);
    bridge.derivedFrom = ["external-heldout-family"];
    bridge.references.push(independent.references[0]);
    const manifest = await buildManifest([bridge, independent], SEED, [fingerprint], bridge.derivedFrom);
    expect(manifest.entries).toEqual([]);
    expect(manifest.excluded).toContainEqual({ id: independent.id, reason: "shares a split group with held-out family external-heldout-family" });
  });

  it("refuses a mismatched snapshot, unusable training entries and broken parent lineage", async () => {
    const request = await snapshot();
    await expect(applyCorpusWithdrawal(examples, { ...request, priorManifestDigest: "0".repeat(64) })).rejects.toThrow(/manifest digest/);
    const checkpoints = [{ id: "base", trainingEntries: ["absent"], parents: [] }];
    await expect(applyCorpusWithdrawal(examples, { ...request, checkpoints })).rejects.toThrow(/eligible training split/);
    await expect(applyCorpusWithdrawal(examples, { ...request, checkpoints: [{ id: "base", trainingEntries: [], parents: ["missing"] }] }))
      .rejects.toThrow(/Invalid parent lineage/);
    await expect(applyCorpusWithdrawal(examples, { ...request, checkpoints: [{ id: "base", trainingEntries: [], parents: ["base"] }] }))
      .rejects.toThrow(/cycle/);
  });
});
