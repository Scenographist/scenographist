/**
 * Form state and wording for the manual plan calibration view (#558).
 * The transform, tolerance and eligibility rules stay in venue-calibration.ts.
 */
import type { Vec2 } from "../geometry";
import { pointLocation } from "./planar";
import {
  calibrateVenue, measureCalibratedVenue,
  type VenueCalibration, type VenueCalibrationInput, type VenuePlanSource,
} from "./venue-calibration";

export type Confidence = "measured" | "inferred" | "unobserved";
export type SiteUnit = VenueCalibrationInput["siteUnit"];
export interface DraftReference { id: string; planX: string; planZ: string; siteX: string; siteZ: string }
export interface DraftRegion { id: string; confidence: Confidence; outline: Vec2[] }
export interface CalibrationDraft {
  source: VenuePlanSource | null;
  purpose: string;
  toleranceMm: string;
  siteUnit: SiteUnit;
  visuallyAccepted: boolean;
  /** Two references, then the checkpoint that never shapes the fit. */
  references: [DraftReference, DraftReference, DraftReference];
  regions: DraftRegion[];
  /** The first check fixes purpose and tolerance, so neither can be chosen to suit the error. */
  declared: boolean;
}

const reference = (id: string): DraftReference => ({ id, planX: "", planZ: "", siteX: "", siteZ: "" });
const blankReferences = (): CalibrationDraft["references"] => [reference("Reference A"), reference("Reference B"), reference("Checkpoint")];

export const emptyCalibrationDraft = (): CalibrationDraft => ({
  source: null, purpose: "", toleranceMm: "", siteUnit: "m", visuallyAccepted: false,
  references: blankReferences(), regions: [], declared: false,
});

export function calibrationDraftOf(saved: VenueCalibration): CalibrationDraft {
  const [a, b, c] = [...saved.controls, saved.holdout].map(({ id, plan, site }): DraftReference => ({
    id, planX: String(plan.x), planZ: String(plan.z), siteX: String(site.x), siteZ: String(site.z),
  }));
  return {
    source: { ...saved.source }, purpose: saved.purpose, toleranceMm: String(Number((saved.toleranceM * 1000).toFixed(6))),
    siteUnit: saved.siteUnit, visuallyAccepted: saved.visuallyAccepted, references: [a, b, c],
    regions: saved.regions.map(({ id, confidence, outline }) => ({ id, confidence, outline })), declared: true,
  };
}

/** A new file is a new scan. Its positions are unknown until someone marks
 * them again, so no reference or surveyed area carries over. */
export function recheckDraft(draft: CalibrationDraft, file: { id: string; sha256: string }): CalibrationDraft {
  return {
    ...draft, source: { ...file, revision: draft.source ? draft.source.revision + 1 : 1, surveyedOn: "" },
    visuallyAccepted: false, references: blankReferences(), regions: [], declared: false,
  };
}

/** Declaring a new purpose or tolerance needs a fresh checkpoint reading. */
export function redeclareDraft(draft: CalibrationDraft): CalibrationDraft {
  const [a, b, c] = draft.references;
  return { ...draft, declared: false, references: [a, b, { ...c, siteX: "", siteZ: "" }] };
}

const read = (text: string) => text.trim() ? Number(text) : NaN;

/** A marked point, or null while either coordinate is missing. */
export function draftPoint(x: string, z: string): Vec2 | null {
  const point = { x: read(x), z: read(z) };
  return Number.isFinite(point.x) && Number.isFinite(point.z) ? point : null;
}

export function rectangle(a: Vec2, b: Vec2): Vec2[] {
  return [{ x: a.x, z: a.z }, { x: b.x, z: a.z }, { x: b.x, z: b.z }, { x: a.x, z: b.z }];
}

export type BuiltCalibration = { input: VenueCalibrationInput; result: VenueCalibration; error?: undefined }
  | { input?: undefined; result?: undefined; error: string };

export function buildCalibration(draft: CalibrationDraft): BuiltCalibration {
  if (!draft.source) return { error: "Choose the plan file first." };
  if (!draft.source.surveyedOn) return { error: "Enter the survey date." };
  if (!draft.purpose.trim()) return { error: "Say what the measurements are for." };
  const toleranceMm = read(draft.toleranceMm);
  if (!(toleranceMm > 0) || !Number.isFinite(toleranceMm)) return { error: "Enter the largest error you can accept, above 0 mm." };
  const marked: { id: string; plan: Vec2; site: Vec2 }[] = [];
  for (const row of draft.references) {
    const plan = draftPoint(row.planX, row.planZ), site = draftPoint(row.siteX, row.siteZ);
    if (!plan) return { error: `Mark ${row.id} on the plan.` };
    if (!site) return { error: `Enter where ${row.id} was measured on site.` };
    marked.push({ id: row.id, plan, site });
  }
  const regions: VenueCalibrationInput["regions"] = [];
  for (const { id, outline, confidence } of draft.regions) {
    if (confidence !== "measured") { regions.push({ id, outline, confidence }); continue; }
    const observationIds = marked.filter(row => pointLocation(row.plan, outline) !== "outside").map(row => row.id);
    if (!observationIds.length) return { error: `${id} has no reference or checkpoint inside it, so it can't be marked measured.` };
    regions.push({ id, outline, confidence, observationIds });
  }
  const input: VenueCalibrationInput = {
    source: draft.source, visuallyAccepted: draft.visuallyAccepted, purpose: draft.purpose.trim(), toleranceM: toleranceMm / 1000,
    siteUnit: draft.siteUnit, controls: [marked[0], marked[1]], holdout: marked[2], regions,
  };
  try {
    return { input, result: calibrateVenue(input) };
  } catch (error) {
    return { error: explain(error) };
  }
}

function explain(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  if (/away from the control/.test(message)) return "Move the checkpoint off the line between Reference A and Reference B. On that line it can't show a stretched plan.";
  if (/distinct points/.test(message)) return "Reference A and Reference B need two different positions, on the plan and on site.";
  if (/±10000/.test(message)) return "A position is too large. Plan positions and site metres must stay within 10,000.";
  return "This calibration isn't valid. Check the positions and areas.";
}

export type MeasureOutcome = { metres: number; reason: null } | { metres: null; reason: string };
const reasons = {
  "source-changed": "This scan changed after calibration. Recheck it first.",
  "purpose-mismatch": "The calibration was made for another purpose.",
  "holdout-rejected": "The checkpoint was rejected, so this plan can't be measured.",
  "unmeasured-region": "The line leaves the measured area, so its length is unknown.",
} as const;

export function measureOnPlan(result: VenueCalibration, source: VenuePlanSource, from: Vec2, to: Vec2): MeasureOutcome {
  try {
    const answer = measureCalibratedVenue(result, source, { purpose: result.purpose, from, to });
    return answer.eligible ? { metres: answer.metres, reason: null } : { metres: null, reason: reasons[answer.reason] };
  } catch {
    return { metres: null, reason: "Choose two different points on the plan." };
  }
}

/** Compare what the scene holds with what this form would write. Both sides
 * pass through the schema, so stored field order does not matter. */
export function sameCalibration(saved: VenueCalibration | null, input: VenueCalibrationInput | undefined) {
  if (!saved || !input) return false;
  const normal = (result: VenueCalibration) => JSON.stringify(buildCalibration(calibrationDraftOf(result)).input);
  const stored = normal(saved);
  return stored !== undefined && stored === normal(calibrateVenue(input));
}
