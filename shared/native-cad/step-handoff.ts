import { savedCadParamsSchema, type SavedCadParams } from "./saved";

export const FROZEN_STEP_MAX_OCCURRENCES = 63;
export const FROZEN_STEP_MAX_DEFINITIONS = 32;

type AssemblyParams = SavedCadParams & { recipe: Exclude<SavedCadParams["recipe"], { version: 1 }> };

export function stepPartEligibility(raw: unknown):
  | { eligible: true; params: AssemblyParams }
  | { eligible: false; reason: string; status: 409 | 422; featureIds?: string[] } {
  const parsed = savedCadParamsSchema.safeParse(raw);
  if (!parsed.success) return { eligible: false, reason: "saved CAD recipe is missing or invalid", status: 422 };
  const { recipe, provenance, featureIds } = parsed.data;
  if (recipe.version === 1) return { eligible: false, reason: "legacy CAD v1 requires the flat STEP export", status: 422, featureIds };
  if (provenance !== "authored") return { eligible: false, reason: "the recipe's authored provenance is unverified", status: 409, featureIds };
  return { eligible: true, params: { ...parsed.data, recipe } };
}
