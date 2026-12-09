/** Offline, authored-label evaluation. Never invokes an AI binding. */
import { createBreakdownSchema, modelBreakdownSchema, normalizeBreakdownRows, layoutBreakdown } from "./breakdown";
import { validateScene } from "./scene";
import { describeUnitConflict, explicitUnitConflicts } from "./breakdown-units";

export interface ExpectedBreakdownElement {
  element: string;
  quantity: number;
  size: { width: number; depth: number; height: number };
  /** null means the brief supplies no material: do not score an assumption. */
  material: string | null;
}
export interface BreakdownRecording {
  id: string;
  brief: string;
  discipline: string;
  fixedDimensions?: { width: number; depth: number; height: number };
  response: unknown;
  expectedObjectCount: number;
  limitation: string | null;
}
export interface BreakdownEvaluation {
  id: string;
  inputValid: boolean;
  structuredValid: boolean;
  acceptedByValidator: boolean;
  geometryValid: boolean | null;
  labelsComplete: boolean;
  dimensionsMatchLabels: boolean | null;
  quantitiesMatchLabels: boolean | null;
  materialsMatchLabels: boolean | null;
  dimensionallyConsistent: boolean | null;
  verifiedSources: number;
  assumedRows: number;
  /** Sizes that contradict a dimension the brief states with an explicit unit. */
  unitConflicts: string[];
  objectCount: number;
  violations: ReturnType<typeof validateScene>;
  error: string | null;
  limitation: string | null;
}

export function evaluateBreakdownRecording(fixture: BreakdownRecording, labels?: ExpectedBreakdownElement[]): BreakdownEvaluation {
  const result: BreakdownEvaluation = {
    id: fixture.id, inputValid: false, structuredValid: false, acceptedByValidator: false,
    geometryValid: null, labelsComplete: false, dimensionsMatchLabels: null,
    quantitiesMatchLabels: null, materialsMatchLabels: null, dimensionallyConsistent: null,
    verifiedSources: 0, assumedRows: 0, unitConflicts: [], objectCount: 0, violations: [], error: null,
    limitation: fixture.limitation,
  };
  try {
    const input = createBreakdownSchema.parse({ projectId: "evaluation", brief: fixture.brief,
      discipline: fixture.discipline, fixedDimensions: fixture.fixedDimensions });
    result.inputValid = true;
    const raw = typeof fixture.response === "string" ? JSON.parse(fixture.response) : fixture.response;
    const parsed = modelBreakdownSchema.parse(raw);
    result.structuredValid = true;
    if (parsed.missing.length || !parsed.rows.length) throw new Error("Brief lacks objects or spatial details");
    const rows = normalizeBreakdownRows(parsed.rows, fixture.brief, input.fixedDimensions);
    result.unitConflicts = explicitUnitConflicts(rows, fixture.brief).map(describeUnitConflict);
    if (result.unitConflicts.length) throw new Error(result.unitConflicts.join("; "));
    result.acceptedByValidator = true;
    result.verifiedSources = rows.filter(row => !row.assumed).length;
    result.assumedRows = rows.filter(row => row.assumed).length;
    const layout = layoutBreakdown(rows, input.fixedDimensions);
    result.objectCount = layout.objects.length;
    result.violations = validateScene({ id: "evaluation", projectId: "evaluation", title: fixture.id,
      discipline: input.discipline, revision: 0, settings: {}, bounds: layout.bounds,
      objects: layout.objects.map(object => ({ ...object, provenance: "exact" })) });
    result.geometryValid = result.violations.length === 0;
    // Match unique authored names, independent of model row order. Ambiguous,
    // missing or extra names fail label matching rather than silently aligning.
    if (labels?.length) {
      const matches = labels.map(label => rows.filter(row => row.element === label.element));
      result.labelsComplete = labels.length === rows.length && new Set(labels.map(label => label.element)).size === labels.length
        && matches.every(found => found.length === 1);
      result.dimensionsMatchLabels = result.labelsComplete && labels.every((label, i) =>
        (["width", "depth", "height"] as const).every(axis => Math.abs(matches[i][0].size[axis] - label.size[axis]) <= 1e-9));
      result.quantitiesMatchLabels = result.labelsComplete && labels.every((label, i) => matches[i][0].quantity === label.quantity);
      result.materialsMatchLabels = labels.some(label => label.material !== null)
        ? result.labelsComplete && labels.every((label, i) => label.material === null
          || matches[i][0].material.trim().toLowerCase() === label.material.trim().toLowerCase())
        : null;
      result.dimensionallyConsistent = result.geometryValid && result.dimensionsMatchLabels
        && result.quantitiesMatchLabels && result.objectCount === fixture.expectedObjectCount;
    }
  } catch (error) {
    result.error = (error instanceof Error ? error.message : "Invalid recording").slice(0, 1000);
  }
  return result;
}

/**
 * A synthetic compatibility recording (units, venue fields, malformed or
 * interrupted output). It carries its own authored labels and the verdict the
 * evaluator must reach; a mismatch fails the offline report.
 */
export interface CompatibilityRecording extends BreakdownRecording {
  group: "units" | "venue" | "output";
  note: string;
  responseOrigin: string;
  labels: ExpectedBreakdownElement[];
  expected: Partial<Omit<BreakdownEvaluation, "id" | "violations" | "limitation">>;
}
/** Names every expected field the evaluation disagrees with. */
export function compatibilityMismatches(result: BreakdownEvaluation, expected: CompatibilityRecording["expected"]): string[] {
  return Object.entries(expected).filter(([key, value]) => result[key as keyof BreakdownEvaluation] !== value)
    .map(([key, value]) => `${key}: expected ${JSON.stringify(value)}, got ${JSON.stringify(result[key as keyof BreakdownEvaluation])}`);
}
