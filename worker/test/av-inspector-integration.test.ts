import { expect, it } from 'vitest';
import { inspectAv, type AvInspectorInput } from '../../shared/lens/experience/av-inspector';
const measured = <T>(value: T) => ({ state: 'measured', value, source: 'survey', reference: 'synthetic hand fixture' }) as const;
const input: AvInspectorInput = {
  screenWidthM: measured(4), screenHeightM: measured(2.25),
  screenPlacement: measured({ position: { x: 0, y: 2, z: 0 }, rotationDegrees: { x: 0, y: 0, z: 90 } }),
  lensThrowRatio: { state: 'missing' }, lensPosition: { state: 'missing' }, viewerEye: { state: 'missing' },
  ceilingHeightM: { state: 'assumed', value: 3.2, source: 'estimate', reference: 'unverified ceiling' },
};
it('uses the actual rotated screen corners for ceiling clearance, including a rolled width', () => {
  // A 90° roll puts the 4m width vertically: top=2+4/2=4m, clearance=3.2-4=-0.8m.
  const result = inspectAv(input).results.find(r => r.id === 'screenTopCeilingClearanceM')!;
  expect(result.value).toBeCloseTo(-0.8, 9);
  expect(result.evidence).toBe('assumed');
});
it('refuses an estimate presented as measured input', () => {
  expect(() => inspectAv({ ...input, ceilingHeightM: { state: 'measured', source: 'estimate', reference: 'guess', value: 3.2 } })).toThrow('An estimate cannot be labelled measured');
});
