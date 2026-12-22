import { z } from "zod";
import { matchFeatures, scoreBrief, type BriefScore, type HeldOutBrief, type RunnerOutput } from "./evaluate";

const reason = z.enum(["missing-scale", "ambiguous-reference", "conflicting-constraints"]);
const material = z.discriminatedUnion("status", [
  z.object({ status: z.literal("sourced"), catalogId: z.string().min(1).max(120) }).strict(),
  z.object({ status: z.literal("unknown") }).strict(),
]);
const disposition = z.discriminatedUnion("status", [
  z.object({ status: z.literal("abstained"), reason }).strict(),
  z.object({ status: z.literal("proposed"), materials: z.array(material).max(200) }).strict(),
]);
export type SpecialistDisposition = z.infer<typeof disposition>;

export interface SpecialistCase {
  brief: HeldOutBrief;
  /** Expected material per requested feature, in feature order. */
  expected: SpecialistDisposition;
}

/** Qualification supplements v1 scene scoring without changing historical reports. */
export function qualifySpecialist(
  fixture: SpecialistCase,
  response: { disposition: unknown; output?: RunnerOutput },
): { decisionCorrect: boolean; materialsCorrect: boolean | null; spatial: BriefScore | null } {
  const parsed = disposition.safeParse(response.disposition);
  if (!parsed.success)
    return { decisionCorrect: false, materialsCorrect: null, spatial: null };
  const actual = parsed.data;
  const expected = fixture.expected;
  if (actual.status === "abstained")
    return {
      decisionCorrect: expected.status === "abstained" && actual.reason === expected.reason && response.output === undefined,
      materialsCorrect: null,
      spatial: null,
    };
  if (expected.status === "abstained" || response.output?.status !== "predicted")
    return { decisionCorrect: false, materialsCorrect: null, spatial: null };
  const output = response.output;
  const spatial = scoreBrief({ id: "specialist-qualification", run: () => output }, fixture.brief);
  const recipe = output.prediction.recipe;
  const featureIds = spatial.status === "scored" ? matchFeatures(recipe, fixture.brief.features) : [];
  const objects = new Map(spatial.status === "scored" ? recipe.objects.map((object) => [object.id, object]) : []);
  const materialsCorrect = spatial.status === "scored"
    && spatial.featuresCovered === fixture.brief.features.length
    && actual.materials.length === fixture.brief.features.length
    && expected.materials.length === actual.materials.length
    && actual.materials.every((claim, index) => {
      const target = expected.materials[index];
      const assigned = objects.get(featureIds[index] ?? "")?.material;
      return target.status === "unknown"
        ? claim.status === "unknown" && assigned === null
        : claim.status === "sourced" && claim.catalogId === target.catalogId && assigned === claim.catalogId;
    });
  return { decisionCorrect: spatial.status === "scored", materialsCorrect, spatial };
}
