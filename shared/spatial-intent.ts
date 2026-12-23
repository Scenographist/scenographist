import { z } from "zod";
import { parseLength } from "./units";

export const spatialLocale = z.enum(["en", "fr", "tr", "ar"]);
export const spatialQuantity = z.object({
  text: z.string().trim().min(1).max(140),
  locale: spatialLocale,
  evidence: z.enum(["designer-supplied", "reference-estimate"]),
}).strict();

export type SpatialQuantity = z.infer<typeof spatialQuantity>;
const arabicDigits = "٠١٢٣٤٥٦٧٨٩";
const explicitUnit = /(?:mm|cm|metres?|meters?|m|feet|foot|ft|inches|inch|in|['"′″])$/i;

/** Normalize only explicitly supported notation and retain the supplied text separately. */
export function spatialMetres({ text, locale }: SpatialQuantity): number | null {
  let normalized = text.trim().replace(/[\u00a0\u202f]/g, " ");
  if (locale === "ar")
    normalized = normalized.replace(/[٠-٩]/g, digit => String(arabicDigits.indexOf(digit))).replace(/٫/g, ".");
  if (locale === "fr" || locale === "tr") {
    if (normalized.includes(".") && normalized.includes(",")) return null;
    if (normalized.includes(",")) normalized = normalized.replace(/(?<=\d),(?=\d)/g, ".");
  }
  if (!explicitUnit.test(normalized)) return null;
  return parseLength(normalized);
}
