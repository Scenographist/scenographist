/**
 * Experiential example schema and corpus manifest (#375 M2). Synthetic,
 * authored examples only: no client data, no download, no training, no model.
 */
import { describe, expect, it } from "vitest";
import { authoredExamples, exhibitRoute, filmTwoCameras, venueMissingClearance } from "../../evals/corpus/examples";
import {
  checkExample,
  constraintFailures,
  exampleSchema,
  permits,
  trainingEligible,
  type Example,
  type ExampleInput,
} from "../../shared/corpus/example";
import { buildManifest, familyGroups, generateVariants, splitOf } from "../../shared/corpus/corpus";

const parse = (e: ExampleInput) => exampleSchema.parse(e);
const all = () => authoredExamples.map(parse);
const clone = <T,>(v: T): T => structuredClone(v);

describe("example schema (v1)", () => {
  it.each(authoredExamples.map((e) => [e.id, e] as const))("%s parses with no problems", (_id, e) => {
    expect(checkExample(e).problems).toEqual([]);
  });

  it("records source and permission for each reference, and refuses unresolved or revoked permission", () => {
    for (const status of ["unresolved", "revoked"] as const) {
      const e = clone(venueMissingClearance);
      e.references![0].permission.status = status;
      expect(checkExample(e).problems).toContain(`Reference studio-plan permission is ${status}`);
    }
    const e = clone(venueMissingClearance) as Record<string, unknown> & ExampleInput;
    delete (e.references![0] as Partial<(typeof e.references)[0]>).permission;
    expect(checkExample(e).example).toBeNull();
  });

  it("excludes private client work from training by default, and includes it only with a consent record", () => {
    const client = parse({ ...clone(exhibitRoute), privacy: { client: true } });
    expect(client.privacy.trainingUse).toBe("excluded");
    expect(trainingEligible(client)).toBe(false);
    const asked = { ...clone(exhibitRoute), privacy: { client: true, trainingUse: "included" as const } };
    expect(checkExample(asked).problems).toContain("Client work is excluded from training without a consent record");
    expect(trainingEligible(parse({ ...clone(exhibitRoute), privacy: { client: true, trainingUse: "included", consentRecord: "consent-001" } }))).toBe(true);
    // Authored, not client work: eligible unless a source's scope stops short of training.
    expect(all().filter((e) => !trainingEligible(e)).map((e) => e.id)).toEqual(["film-stairwell-chase"]);
  });

  it("tracks provenance per dimension, with an unmeasured clearance kept as null", () => {
    const venue = parse(venueMissingClearance);
    expect(venue.measurements.find((m) => m.axis === "clearance")).toEqual({ target: "bounds", axis: "clearance", value: null, provenance: "unmeasured", referenceId: null, span: null });
    const forged = clone(venueMissingClearance);
    forged.measurements[2] = { ...forged.measurements[2], value: 6 };
    expect(checkExample(forged).example).toBeNull();
    const dangling = clone(venueMissingClearance);
    dangling.measurements[0] = { ...dangling.measurements[0], referenceId: "nowhere" };
    expect(checkExample(dangling).problems).toContain("Measurement of bounds cites a missing reference");
  });

  it("stores the recipe as native scene objects and refuses one the native validator rejects", () => {
    const broken = clone(exhibitRoute);
    broken.revisions[0].recipe.objects.push({ ...broken.revisions[0].recipe.objects[1] }); // duplicate id
    expect(checkExample(broken).problems.some((p) => p.includes("duplicate-id"))).toBe(true);
    const unknown = clone(exhibitRoute);
    (unknown.revisions[0].recipe.objects[0] as { kind: string }).kind = "hologram";
    expect(checkExample(unknown).example).toBeNull();
  });

  it("keeps sound and time as inert references: no tracks, levels or changes", () => {
    const withTrack = clone(filmTwoCameras) as unknown as { time: Record<string, unknown>[] };
    withTrack.time[0].tracks = [];
    expect(exampleSchema.safeParse(withTrack).success).toBe(false);
    const dangling = clone(exhibitRoute);
    dangling.time[0].objectId = "nowhere";
    expect(checkExample(dangling).problems).toContain("Time reference surf points at a missing object");
  });

  it("captures an expert change as native operations that turn the before revision into the after revision", () => {
    expect(checkExample(venueMissingClearance).problems).toEqual([]);
    const wrong = clone(venueMissingClearance);
    wrong.edits[0].ops = [{ type: "move", id: "seating", position: { x: 0, y: 0.75, z: 9 } }];
    expect(checkExample(wrong).problems).toContain("Edit aisle: its operations do not turn r0 into r1");
    const missing = clone(venueMissingClearance);
    missing.edits[0].ops = [{ type: "move", id: "nowhere", position: { x: 0, y: 0, z: 0 } }];
    expect(checkExample(missing).problems.some((p) => p.startsWith("Edit aisle:"))).toBe(true);
  });

  it("ties outcomes, reviews and machine checks to existing revisions, and keeps reviews and checks apart", () => {
    const e = clone(venueMissingClearance);
    e.outcomes.push({ revision: "r9", kind: "export", result: "produced", note: "" });
    expect(checkExample(e).problems).toContain("Outcome refers to missing revision r9");
    // A machine result cannot be filed as a review, nor a review name a person.
    const asReview = clone(venueMissingClearance) as unknown as { reviews: Record<string, unknown>[] };
    asReview.reviews.push({ revision: "r1", reviewer: "machine", judgment: "accept", notes: "" });
    expect(exampleSchema.safeParse(asReview).success).toBe(false);
    const withPassed = clone(venueMissingClearance) as unknown as { reviews: Record<string, unknown>[] };
    withPassed.reviews[0].passed = true;
    expect(exampleSchema.safeParse(withPassed).success).toBe(false);
  });

  it("checks the authored constraints the edits were made for", () => {
    const venue = parse(venueMissingClearance);
    expect(constraintFailures(venue.revisions[0].recipe, venue.constraints)).toEqual([
      { kind: "min-clearance", message: "stage and seating are 1.00 m apart; 1.2 m needed" },
    ]);
    expect(constraintFailures(venue.revisions[1].recipe, venue.constraints)).toEqual([]);
    const film = parse(filmTwoCameras);
    expect(film.revisions[0].recipe.objects.filter((o) => o.kind === "camera").map((o) => o.id)).toEqual(["cam-a", "cam-b"]);
    expect(constraintFailures(film.revisions[0].recipe, film.constraints)).toEqual([]);
    const exhibit = parse(exhibitRoute);
    const swapped = { ...exhibit.revisions[0].recipe, objects: exhibit.revisions[0].recipe.objects.map((o) => (o.id === "intro" ? { ...o, position: { ...o.position, x: 8 } } : o)) };
    expect(constraintFailures(swapped, exhibit.constraints).map((f) => f.kind)).toContain("route-order");
  });
});

describe("corpus manifest", () => {
  const SEED = "corpus-seed-2026-12-11";

  it("assigns splits by family, deterministically, before variants exist", async () => {
    const a = await buildManifest(all(), SEED), b = await buildManifest(all().reverse(), SEED);
    expect(a.entries).toEqual(b.entries);
    expect(a.digest).toBe(b.digest);
    for (const e of a.entries) expect(e.split).toBe(await splitOf(e.familyId, SEED));
    expect((await buildManifest(all(), "another-seed")).digest).not.toBe(a.digest);
  });

  it("keeps families that share a source fingerprint in one split", async () => {
    const shared = clone(filmTwoCameras);
    shared.references![0] = { ...shared.references![0], fingerprint: venueMissingClearance.references![0].fingerprint };
    const examples = [parse(venueMissingClearance), parse(shared), parse(exhibitRoute)];
    expect(familyGroups(examples).get("fam-diner-set")).toBe(familyGroups(examples).get("fam-studio-theatre"));
    // Search for a seed that would split the two families apart if they were not grouped.
    let seed = 0;
    while ((await splitOf("fam-studio-theatre", `s${seed}`)) === (await splitOf("fam-diner-set", `s${seed}`))) seed++;
    const m = await buildManifest(examples, `s${seed}`);
    const split = (id: string) => m.entries.find((e) => e.id === id)!.split;
    expect(split("film-diner-set")).toBe(split("venue-studio-theatre"));
  });

  it("generates bounded native variants that pass the native validator and the hard constraints", () => {
    for (const e of all().filter((x) => permits(x, "variants"))) {
      const variants = generateVariants(e, 3, 42);
      expect(variants.length).toBeGreaterThan(0);
      for (const v of variants) {
        expect(checkExample(v).problems).toEqual([]);
        expect(v).toMatchObject({ parentId: e.id, familyId: e.familyId, synthetic: true, reviews: [], edits: [] });
        expect(constraintFailures(v.revisions[0].recipe, v.constraints)).toEqual([]);
        const before = e.revisions.at(-1)!.recipe.objects, after = v.revisions[0].recipe.objects;
        for (const o of after) {
          const p = before.find((b) => b.id === o.id)!;
          expect(Math.abs(o.position.x - p.position.x)).toBeLessThanOrEqual(0.5 + 1e-9);
          if (p.locked || p.kind === "camera") expect(o).toEqual(p);
        }
      }
      expect(generateVariants(e, 3, 42)).toEqual(variants); // same seed, same variants
    }
  });

  it("gives every derived variant its parent's split", async () => {
    const parents = all();
    const variants = parents.flatMap((e) => generateVariants(e, 2, 7));
    const m = await buildManifest([...parents, ...variants], SEED);
    for (const v of variants) {
      const entry = m.entries.find((x) => x.id === v.id)!, parent = m.entries.find((x) => x.id === v.parentId)!;
      expect(entry.split).toBe(parent.split);
    }
  });

  it("drops a revoked source, every example that cites it and every variant descended from one", async () => {
    const parents = all();
    const variants = parents.flatMap((e) => generateVariants(e, 2, 7));
    const revoked = venueMissingClearance.references![0].fingerprint;
    const m = await buildManifest([...parents, ...variants], SEED, [revoked]);
    expect(m.entries.some((e) => e.familyId === "fam-studio-theatre")).toBe(false);
    expect(m.excluded.find((x) => x.id === "venue-studio-theatre")?.reason).toBe("cites a revoked source");
    expect(m.excluded.filter((x) => x.id.startsWith("venue-studio-theatre.v")).length).toBe(variants.filter((v) => v.familyId === "fam-studio-theatre").length);
    // An orphaned variant (parent absent) is never admitted either.
    const orphan = await buildManifest([variants[variants.length - 1]], SEED);
    expect(orphan.entries).toEqual([]);
  });

  it("records the seed, generator and a digest that changes when any example changes", async () => {
    const m = await buildManifest(all(), SEED);
    expect(m).toMatchObject({ schema: "scenographist.corpus-manifest/v1", seed: SEED, generator: "native-variants/1" });
    expect(m.digest).toMatch(/^[0-9a-f]{64}$/);
    const edited = all() as Example[];
    edited[1] = { ...edited[1], brief: `${edited[1].brief} ` };
    expect((await buildManifest(edited, SEED)).digest).not.toBe(m.digest);
  });
});
