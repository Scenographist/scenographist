import { describe, expect, it } from 'vitest';
import { checkFabrication } from '../../shared/native-cad/fabrication';
import { emptyFitDraft, fitChecks, fitRows, fitVerdict, partEnvelope, sheetPlacement, type FitDraft } from '../../shared/native-cad/fabrication-review';
import { proposeCadPart } from '../../shared/cad-part';

const part = { width: 3000, length: 500, thickness: 18 };
/** The #571 synthetic panel, sheet, joint, turn and tool. */
function draft(over: Partial<FitDraft> = {}): FitDraft {
  return { ...emptyFitDraft(), stockId: 'Ply A', stockWidth: '2440', stockLength: '1220', stockThickness: '19', cut: '3',
    partTolerance: '0.2', stockTolerance: '0.2', gap: '0.6', gapMinimum: '0.2', gapMinus: '0.6', gapPlus: '0.6',
    packedWidth: '1200', packedLength: '500', turnWidth: '1200', turnLength: '1400',
    toolClear: '14', toolNeeded: '15', toolDepth: '30', toolDepthNeeded: '35', density: '600', densitySource: 'Synthetic', ...over };
}
function review(input: FitDraft, size = part) {
  const built = fitChecks(input, size, 'panel');
  if (!built.checks) throw new Error(built.error);
  const report = checkFabrication(built.checks, 0.027);
  const rows = fitRows(built.checks, report, input.evidence);
  return { checks: built.checks, report, rows, verdict: fitVerdict(rows), states: rows.map(row => row.state) };
}
const measured = { part: 'measured', stock: 'measured', joint: 'measured', turn: 'measured', tool: 'measured', density: 'measured' } as const;
const clear = { gap: '1', turnWidth: '1400', toolClear: '16', toolDepth: '40' };

describe('part envelope from the CAD recipe', () => {
  it('takes the thinnest side as thickness and drops binary noise', () => {
    expect(partEnvelope(proposeCadPart('panel width 3000mm depth 500mm height 18mm'))).toEqual(part);
  });
  it('uses the part itself, not its placement, for analytic recipes', () => {
    const c = Math.SQRT1_2;
    expect(partEnvelope({ version: 3, id: 'plate', revision: 1, units: 'm', kind: 'plate-bore', width: 0.2, height: 0.1, thickness: 0.01,
      tolerance: 1e-7, chordError: 1e-4, maximumSegments: 128, bore: { id: 'bore', center: [0, 0], radius: 0.01 },
      workplane: { origin: [0, 0, 0], u: [c, c, 0], v: [-c, c, 0] } })).toEqual({ width: 200, length: 100, thickness: 10 });
  });
  it('refuses a recipe that makes several pieces', () => {
    const recipe = proposeCadPart('panel width 1m depth 10cm height 1m');
    recipe.components[0].repeat = { count: 2, offset: { x: 2, y: 0, z: 0 } };
    expect(partEnvelope(recipe)).toBeNull();
  });
});

describe('fit check wording', () => {
  it('names the sheet first and keeps every other conflict', () => {
    const { rows, states, verdict } = review(draft());
    expect(3000 * 500).toBeLessThan(2440 * 1220);
    expect(states).toEqual(['conflict', 'conflict', 'conflict', 'conflict']);
    expect(verdict).toMatchObject({ label: 'Does not fit', first: { label: 'Sheet' } });
    expect(rows[1].detail).toBe('Gap can be 0 mm to 1.2 mm. It needs at least 0.2 mm.');
  });
  it('holds a blocked turn or tool while the sheet fits', () => {
    const small = { width: 1000, length: 500, thickness: 18 };
    expect(review(draft({ ...clear, turnWidth: '1200', evidence: { ...measured } }), small)).toMatchObject({
      states: ['fits', 'fits', 'conflict', 'fits'], verdict: { first: { label: 'Route in' } } });
    expect(review(draft({ ...clear, toolClear: '14', evidence: { ...measured } }), small)).toMatchObject({
      states: ['fits', 'fits', 'fits', 'conflict'], verdict: { first: { label: 'Fastener access' } } });
  });
  it('says Verify on site until every input is measured', () => {
    const small = { width: 1000, length: 500, thickness: 18 };
    expect(review(draft(clear), small).verdict.label).toBe('Verify on site');
    expect(review(draft({ ...clear, evidence: { ...measured } }), small).verdict.label).toBe('Fits on paper');
    expect(review(draft({ ...clear, evidence: { ...measured, part: 'assumed' } }), small).states[0]).toBe('verify');
  });
  it('shows a blank group as missing and never as a fit', () => {
    const { rows, verdict } = review({ ...emptyFitDraft(), stockId: 'Ply A', stockWidth: '2440', stockLength: '1220', stockThickness: '19', cut: '3', evidence: { ...measured } },
      { width: 1000, length: 500, thickness: 18 });
    expect(rows.map(row => [row.evidence, row.state])).toEqual([['measured', 'verify'], ['missing', 'verify'], ['missing', 'verify'], ['missing', 'verify']]);
    expect(verdict.label).toBe('Verify on site');
  });
  it('draws the turned part when only that direction fits', () => {
    const tall = { width: 1200, length: 2400, thickness: 18 };
    const { checks, report } = review(draft(), tall);
    expect(sheetPlacement(checks, report)).toMatchObject({ angle: 90, width: 2400, length: 1200 });
    expect(review(draft({ mayTurn: false }), tall).states[0]).toBe('conflict');
  });
});

it('refuses half-filled groups instead of dropping them', () => {
  const error = (over: Partial<FitDraft>) => fitChecks(draft(over), part, 'panel').error;
  expect(error({ gapMinimum: '' })).toBe('Enter smallest gap that works.');
  expect(error({ gap: '', gapMinimum: '' })).toBe('Enter the designed gap and the smallest gap that works.');
  expect(error({ toolDepth: '' })).toBe('Enter clear depth.');
  expect(error({ densitySource: ' ' })).toBe('Say where the density comes from.');
  expect(error({ cut: 'three' })).toBe('Cut allowance per edge must be a number, 0 or more.');
  expect(error({ stockWidth: '', stockLength: '', stockThickness: '', cut: '' })).toBe('Enter the sheet size and cut allowance.');
  expect(error({ stockWidth: '0' })).toMatch(/^Check size width/);
});
