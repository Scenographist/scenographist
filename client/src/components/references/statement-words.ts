import type { EvidenceItem, EvidenceSource } from "@shared/project-evidence";
import { lengthInput, METRES_PER_FOOT, METRES_PER_INCH } from "@shared/units";
import { formatLength, type DisplayUnits } from "@/lib/units";
import { inWords } from "./sheet";

/** Units a drawing can carry, in metres. The server calls this the drawing's scale. */
export const DRAWN_UNITS = { m: 1, cm: 0.01, mm: 0.001, ft: METRES_PER_FOOT, in: METRES_PER_INCH } as const;
export type DrawnUnit = keyof typeof DRAWN_UNITS;
export const UNIT_NAMES: Record<DrawnUnit, string> = { m: "metres", cm: "centimetres", mm: "millimetres", ft: "feet", in: "inches" };
export const unitOf = (metresPerUnit: number | null) =>
  (Object.keys(DRAWN_UNITS) as DrawnUnit[]).find((unit) => DRAWN_UNITS[unit] === metresPerUnit);

/** At least two decimals, as drawings write them, and never fewer than the size has. */
export const metresText = (metres: number) => {
  const all = lengthInput(metres);
  return `${/\.\d\d|e/.test(all) ? all : metres.toFixed(2)} m`;
};
/** Two sizes in the units somebody works in. Feet are rounded, so two that then read the same also say their metres. */
export function sizesText(metres: readonly number[], units: DisplayUnits): string[] {
  if (units === "metric") return metres.map(metresText);
  const texts = metres.map((one) => formatLength(one, units));
  return new Set(texts).size === texts.length ? texts : texts.map((text, n) => `${text} (${metresText(metres[n])})`);
}
const capital = (text: string) => text[0].toUpperCase() + text.slice(1);

/** What a statement claims, apart from its own words. */
export function claimOf({ text, decision: { intent } }: Pick<EvidenceItem, "text" | "decision">): string {
  if (intent.role === "dimension") {
    const unit = unitOf(intent.metresPerUnit);
    return `${capital(intent.axis)} ${metresText(intent.metres)}, ${unit ? `written in ${UNIT_NAMES[unit]}` : intent.metresPerUnit === null ? "no unit written" : `1 unit is ${metresText(intent.metresPerUnit)}`}`;
  }
  if (intent.role === "palette") return `Colour: ${intent.description}`;
  return shortened(text) === intent.description ? "Context" : `Context: ${intent.description}`;
}
/** The server wants context in up to 160 characters too; the statement's own beginning serves. */
export const shortened = (text: string) => text.trim().slice(0, 160).replace(/[\uD800-\uDBFF]$/, "").trim();

export function placeOf(locator: EvidenceItem["decision"]["locator"]): string {
  switch (locator.kind) {
    case "pdf": return `Page ${locator.page}, ${inWords(locator.region)}`;
    case "image": return capital(inWords(locator.region));
    case "glb": return "The whole model";
    default: return "In the brief";
  }
}

/** The day, with its year when that is another one. */
export function day(iso: string, now = new Date()): string {
  const at = new Date(iso);
  return at.toLocaleDateString(undefined, { day: "numeric", month: "short", ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}

/** Why a statement cannot be confirmed as it stands: the rules of worker/services/project-evidence.ts, said before the press. */
export function whyNotConfirm(item: EvidenceItem, source: Pick<EvidenceSource, "state" | "version">): string | null {
  const { intent, locator } = item.decision;
  if (intent.role === "dimension") {
    if (locator.kind === "image") return "A photo has no scale, so this size stays a suggestion.";
    if (item.version !== source.version) return `The file was replaced, so this size cannot be confirmed as it is. Correct it with its place in version ${source.version}.`;
    if (intent.metresPerUnit === null) return "No unit was written with this size. Correct it and name the unit first.";
  }
  if (source.state !== "ready") return "The file cannot be opened, so there is nothing to check this against.";
  return null;
}

/** The name a statement is stored under: the server keeps small letters, digits and hyphens. Null when nothing of it can be kept. */
export function subjectName(typed: string, known: string[]): string | null {
  if (known.includes(typed)) return typed;
  const plain = typed.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  if (/[^\x20-\x7e]/.test(plain)) return null;
  return plain.replace(/[^a-z0-9._:-]+/g, "-").replace(/^[^a-z0-9]+|-+$/g, "").slice(0, 80) || null;
}
export const splitNames = (text: string) => text.split(",").map((name) => name.trim()).filter(Boolean);
