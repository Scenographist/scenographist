/**
 * Form, wording and drawing facts for one fabrication fit check (#571).
 * The rules stay in fabrication.ts; nothing here decides whether a part fits.
 */
import { fabricationInputSchema, type FabricationInput, type checkFabrication } from './fabrication';
import type { SavedCadParams } from './saved';

export type FabricationReport = ReturnType<typeof checkFabrication>;
export type Evidence = 'measured' | 'assumed' | 'missing';
export type EvidenceGroup = 'part' | 'stock' | 'joint' | 'turn' | 'tool' | 'density';

export interface PartEnvelope { width: number; length: number; thickness: number }

// Metres to millimetres without binary noise such as 18.000000000000004.
const mm = (metres: number) => Number((metres * 1000).toFixed(6));

/** One physical part's own envelope, before placement. Null when a recipe
 * holds several bodies or copies: their shared box is not one part to cut. */
export function partEnvelope(recipe: SavedCadParams['recipe']): PartEnvelope | null {
  let sides: number[];
  if (recipe.version === 1) {
    const [body, ...others] = recipe.components;
    if (others.length || (body.repeat?.count ?? 1) > 1) return null;
    sides = [body.size.width, body.size.height, body.size.depth];
  } else if (recipe.version === 2) {
    const span = (axis: 0 | 1) => {
      const values = recipe.profile.outer.map(point => point[axis]);
      return Math.max(...values) - Math.min(...values);
    };
    sides = [span(0), span(1), recipe.extrusion.distance];
  } else {
    sides = recipe.kind === 'cylinder'
      ? [2 * recipe.radius, 2 * recipe.radius, recipe.height]
      : [recipe.width, recipe.height, recipe.thickness];
  }
  const thin = sides.indexOf(Math.min(...sides));
  const [width, length] = sides.filter((_, i) => i !== thin).map(mm);
  return { width, length, thickness: mm(sides[thin]) };
}

const numbers = {
  stockWidth: 'Sheet width', stockLength: 'Sheet length', stockThickness: 'Sheet thickness', cut: 'Cut allowance per edge',
  partTolerance: 'Part tolerance', stockTolerance: 'Sheet tolerance',
  gap: 'Designed gap', gapMinus: 'Gap can shrink by', gapPlus: 'Gap can grow by', gapMinimum: 'Smallest gap that works',
  packedWidth: 'Packed width', packedLength: 'Packed length', turnWidth: 'Turn space width', turnLength: 'Turn space length',
  toolClear: 'Clear width at the fastener', toolNeeded: 'Tool width', toolDepth: 'Clear depth', toolDepthNeeded: 'Tool depth',
  density: 'Density', sequence: 'Assembly step',
} as const;
export type NumberField = keyof typeof numbers;
export const fieldLabel = (field: NumberField) => numbers[field];

export type FitDraft = Record<NumberField, string> & {
  stockId: string; partGrain: string; stockGrain: string; densitySource: string; mayTurn: boolean;
  evidence: Record<EvidenceGroup, 'measured' | 'assumed'>;
};

export function emptyFitDraft(): FitDraft {
  return {
    ...Object.fromEntries(Object.keys(numbers).map(key => [key, ''])) as Record<NumberField, string>,
    stockId: '', partGrain: 'none', stockGrain: 'none', densitySource: '', mayTurn: true,
    evidence: { part: 'assumed', stock: 'assumed', joint: 'assumed', turn: 'assumed', tool: 'assumed', density: 'assumed' },
  };
}

/** Build the endpoint's input. A group left wholly blank stays missing; a
 * half-filled one is an error, so it cannot quietly drop out of the check. */
export function fitChecks(draft: FitDraft, part: PartEnvelope, partId: string):
  { checks: FabricationInput; error?: undefined } | { checks?: undefined; error: string } {
  const problems: string[] = [];
  const read = (field: NumberField) => {
    const text = draft[field].trim();
    if (!text) return null;
    const value = Number(text);
    if (!Number.isFinite(value) || value < 0) problems.push(`${numbers[field]} must be a number, 0 or more.`);
    return value;
  };
  const group = (...fields: NumberField[]) => {
    const values = fields.map(read);
    if (values.every(value => value === null)) return null;
    const gap = values.indexOf(null);
    if (gap >= 0) { problems.push(`Enter ${numbers[fields[gap]].toLowerCase()}.`); return null; }
    return values as number[];
  };
  const stock = group('stockWidth', 'stockLength', 'stockThickness', 'cut');
  if (!stock && !problems.length) problems.push('Enter the sheet size and cut allowance.');
  if (!draft.stockId.trim()) problems.push('Enter a sheet name.');
  const partTolerance = read('partTolerance'), stockTolerance = read('stockTolerance');
  const joint = group('gap', 'gapMinimum');
  const gapRange = group('gapMinus', 'gapPlus');
  if (gapRange && !joint) problems.push('Enter the designed gap and the smallest gap that works.');
  const packed = group('packedWidth', 'packedLength');
  const turn = group('turnWidth', 'turnLength');
  const tool = group('toolClear', 'toolNeeded', 'toolDepth', 'toolDepthNeeded');
  const density = read('density');
  if (density !== null && !draft.densitySource.trim()) problems.push('Say where the density comes from.');
  const sequence = read('sequence');
  if (problems.length || !stock) return { error: problems[0] };
  const even = (value: number | null) => value === null ? null : { minus: value, plus: value };
  const parsed = fabricationInputSchema.safeParse({
    units: 'mm',
    component: {
      id: partId.slice(0, 150), size: part,
      packedSize: packed ? { width: packed[0], length: packed[1], thickness: part.thickness } : part,
      grain: draft.partGrain, allowedRotations: draft.mayTurn ? [0, 90, 180, 270] : [0, 180],
      tolerance: even(partTolerance), sequence: sequence ?? 0,
    },
    stock: {
      id: draft.stockId.trim(), size: { width: stock[0], length: stock[1], thickness: stock[2] }, grain: draft.stockGrain,
      cutAllowancePerEdge: stock[3], tolerance: even(stockTolerance),
      density: density === null ? null : { kgM3: density, source: draft.densitySource.trim(), evidence: draft.evidence.density },
    },
    connection: joint && {
      nominalGap: joint[0], minimumGap: joint[1],
      tolerance: gapRange && { minus: gapRange[0], plus: gapRange[1] },
    },
    access: turn || tool ? {
      turn: turn && { width: turn[0], length: turn[1] },
      tool: tool && { clearDiameter: tool[0], requiredDiameter: tool[1], clearDepth: tool[2], requiredDepth: tool[3] },
    } : null,
  });
  if (parsed.success) return { checks: parsed.data };
  const issue = parsed.error.issues[0];
  return { error: `Check ${issue.path.slice(-2).join(' ')}: ${issue.message}` };
}

const text = (value: number) => `${Number(value.toFixed(3)).toLocaleString('en-US', { maximumFractionDigits: 3 })} mm`;
export type RowState = 'fits' | 'conflict' | 'verify';
export interface FitRow { group: EvidenceGroup; label: string; evidence: Evidence; state: RowState; detail: string }

/** Rows follow the order of work: cut, join, carry in, fasten. */
export function fitRows(input: FabricationInput, report: FabricationReport, evidence: FitDraft['evidence']): FitRow[] {
  const { component, stock } = input;
  const row = (group: EvidenceGroup, label: string, present: boolean, held: boolean, clear: boolean, detail: string): FitRow => {
    const known: Evidence = !present ? 'missing' : evidence[group];
    return { group, label, evidence: known, detail,
      state: held ? 'conflict' : clear && known === 'measured' ? 'fits' : 'verify' };
  };
  const nominal = report.nominalRotations.length > 0;
  const bounded = report.boundedRotations === null ? null : report.boundedRotations.length > 0;
  const { size } = component;
  const sheet = row('stock', 'Sheet', true, !nominal || bounded === false, bounded === true,
    !nominal ? `${text(size.width)} × ${text(size.length)} × ${text(size.thickness)} does not fit ${stock.id} in any allowed direction.`
      : bounded === null ? 'Fits at the stated sizes. Tolerances are missing, so the worst case is unknown.'
        : bounded ? 'Fits at the stated sizes and in the worst case.' : 'Fits at the stated sizes, but not in the worst case.');
  // The sheet result also rests on the part's real size.
  if (sheet.state === 'fits' && evidence.part !== 'measured') sheet.state = 'verify';
  const gap = report.connection, { access } = report;
  // Rounded up, so the stated space is never slightly too small.
  const turnCircle = text(Math.ceil(access.turnDiameter));
  return [
    sheet,
    row('joint', 'Joint', !!gap, report.holds.includes('connection-gap'), gap?.guaranteed === true,
      !gap ? 'No joint details entered.'
        : gap.bounds ? `Gap can be ${text(gap.bounds[0])} to ${text(gap.bounds[1])}. It needs at least ${text(gap.minimum)}.`
          : `Designed gap ${text(gap.nominal)}, needs ${text(gap.minimum)}. Its range is missing.`),
    row('turn', 'Route in', access.turnClear !== null, access.turnClear === false, access.turnClear === true,
      access.turnClear === null ? `Needs a clear circle of ${turnCircle} to turn flat. No turn space entered.`
        : `Needs a clear circle of ${turnCircle} to turn flat. The space is ${text(input.access!.turn!.width)} × ${text(input.access!.turn!.length)}.`),
    row('tool', 'Fastener access', access.toolClear !== null, access.toolClear === false, access.toolClear === true,
      access.toolClear === null ? 'No tool details entered.'
        : `Tool needs ${text(input.access!.tool!.requiredDiameter)} wide and ${text(input.access!.tool!.requiredDepth)} deep. Clear space is ${text(input.access!.tool!.clearDiameter)} and ${text(input.access!.tool!.clearDepth)}.`),
  ];
}

export function fitVerdict(rows: FitRow[]): { state: RowState; label: string; first: FitRow | null } {
  const first = rows.find(row => row.state === 'conflict') ?? null;
  if (first) return { state: 'conflict', label: 'Does not fit', first };
  return rows.some(row => row.state === 'verify')
    ? { state: 'verify', label: 'Verify on site', first: null }
    : { state: 'fits', label: 'Fits on paper', first: null };
}

/** The placement to draw: the first direction that works, else the first allowed. */
export function sheetPlacement(input: FabricationInput, report: FabricationReport) {
  const angle = report.boundedRotations?.[0] ?? report.nominalRotations[0] ?? 0;
  const across = angle === 90 || angle === 270;
  const { width, length } = input.component.size;
  return { angle, width: across ? length : width, length: across ? width : length, trim: input.stock.cutAllowancePerEdge };
}
