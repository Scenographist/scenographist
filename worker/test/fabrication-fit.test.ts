import { expect, it } from 'vitest';
import { checkFabrication, type FabricationInput } from '../../shared/native-cad/fabrication';

function fixture(): FabricationInput {
  return {
    units: 'mm',
    component: { id: 'panel', size: { width: 3000, length: 500, thickness: 18 },
      packedSize: { width: 1200, length: 500, thickness: 18 }, grain: 'none',
      allowedRotations: [0, 90], tolerance: { minus: 0.2, plus: 0.2 }, sequence: 2 },
    stock: { id: 'sheet', size: { width: 2440, length: 1220, thickness: 19 }, grain: 'length',
      cutAllowancePerEdge: 3, tolerance: { minus: 0.2, plus: 0.2 },
      density: { kgM3: 600, source: 'Synthetic density fixture', evidence: 'assumed' } },
    connection: { nominalGap: 0.6, tolerance: { minus: 0.6, plus: 0.6 }, minimumGap: 0.2 },
    access: { turn: { width: 1200, length: 1400 },
      tool: { clearDiameter: 14, requiredDiameter: 15, clearDepth: 30, requiredDepth: 35 } },
  };
}

it('holds oversize stock, insufficient guaranteed gap, turn and fastener access independently', () => {
  const report = checkFabrication(fixture(), 0.027);
  expect(3000 * 500).toBeLessThan(2440 * 1220);
  expect(report.nominalRotations).toEqual([]);
  expect(report.boundedRotations).toEqual([]);
  expect(report.connection).toEqual({ nominal: 0.6, minimum: 0.2, bounds: [0, 1.2], guaranteed: false });
  expect(report.access).toEqual({ turnDiameter: 1300, turnClear: false, toolClear: false });
  expect(report.holds).toEqual(['nominal-stock', 'connection-gap', 'turn-envelope', 'tool-access']);
  expect(report.mass?.kg).toBeCloseTo(16.2, 12);
  expect(report.physicalVerification).toBe('pending');
});

it('distinguishes allowed grain rotation, edge allowance and worst-case dimensional fit', () => {
  const input = fixture();
  input.component.size = { width: 1200, length: 2434, thickness: 18 };
  input.component.grain = 'width';
  const report = checkFabrication(input, 0.05);
  expect(report.nominalRotations).toEqual([90]);
  expect(report.boundedRotations).toEqual([]);
  expect(report.holds).toContain('bounded-stock');
  input.stock.cutAllowancePerEdge = 2;
  const improved = checkFabrication(input, 0.05);
  expect(improved.boundedRotations).toEqual([90]);
  expect(improved.holds).toEqual(['connection-gap', 'turn-envelope', 'tool-access']);
});

it('records missing inputs and keeps physical density independent of appearance', () => {
  const input = fixture();
  input.component.size.width = 1000;
  input.component.tolerance = null;
  input.connection = null;
  input.access = null;
  const report = checkFabrication(input, 0.007);
  const sceneVariants = [{ color: '#ff0000', fabrication: input }, { color: '#1100ff', fabrication: input }];
  expect(sceneVariants.map(variant => checkFabrication(variant.fabrication, 0.007).mass)).toEqual([report.mass, report.mass]);
  expect(report.state).toBe('verify-on-site');
  expect(report.missing).toEqual(['stock-and-component-tolerance', 'connection-tolerance', 'turn-clearance', 'tool-clearance']);
});

it('checks an owned CAD recipe using evaluated volume and refuses cross-owner requests', async () => {
  const { json, registerUser, requestAs, resetDatabase } = await import('./helpers');
  const { createScene } = await import('./scene-fixtures');
  const { proposeCadPart } = await import('../../shared/cad-part');
  await resetDatabase();
  const owner = await registerUser('fabrication-owner@example.test');
  const other = await registerUser('fabrication-other@example.test');
  const scene = await createScene(owner);
  const url = `/api/scenes/${scene.id}/cad-parts/fabrication-check`;
  const input = { spec: proposeCadPart('panel width 3000mm depth 500mm height 18mm'), checks: fixture() };
  expect((await requestAs(other, url, json('POST', input))).status).toBe(404);
  const response = await requestAs(owner, url, json('POST', input));
  expect(response.status).toBe(200);
  const report = await response.json() as ReturnType<typeof checkFabrication>;
  expect(report.mass?.kg).toBeCloseTo(16.2, 12);
  expect(report.holds).toContain('nominal-stock');
  expect(report.physicalVerification).toBe('pending');
});
