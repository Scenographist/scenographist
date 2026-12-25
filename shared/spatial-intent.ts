import { z } from "zod";
import { readLength, type LengthProblem } from "./spatial-meaning";

export const spatialLocale = z.enum(["en", "fr", "tr", "ar"]);
export const spatialQuantity = z.object({
  text: z.string().trim().min(1).max(140),
  locale: spatialLocale,
  /** `checked-alternative`: computed from a blocked request, then chosen by the designer. */
  evidence: z.enum(["designer-supplied", "reference-estimate", "checked-alternative"]),
}).strict();

export type SpatialQuantity = z.infer<typeof spatialQuantity>;

/** The strict reader in `spatial-meaning.ts` is the only one. A number with two readings is never guessed. */
export function spatialMetres({ text, locale }: Pick<SpatialQuantity, "text" | "locale">): number | null {
  const reading = readLength({ text, locale });
  return reading.ok ? reading.metres : null;
}

const questions: Record<LengthProblem, string> = {
  "missing-unit": "Add a unit, such as m, cm or ft",
  "ambiguous-number": "This number can be read two ways. Write it without a thousands separator, using the decimal mark of the chosen notation",
  "unsupported-notation": "Enter one length with units, such as 1.2 m or 120 cm",
};
/** What to ask when a length was refused, or null when it reads. */
export function lengthQuestion({ text, locale }: Pick<SpatialQuantity, "text" | "locale">): string | null {
  const reading = readLength({ text, locale });
  return reading.ok ? null : questions[reading.reason];
}
