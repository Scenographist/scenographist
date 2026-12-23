import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { nativeStepBundle, type NativeStepInput } from '../../worker/services/export/native-step';
import { checkFabrication } from '../../shared/native-cad/fabrication';

const out = process.argv[2];
if (!out) throw new Error('Usage: fabrication-fixture.ts <output directory>');
const workplane = { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0] } as const;
const vertices = Array.from({ length: 24 }, (_, index) => {
  const angle = 2 * Math.PI * index / 24;
  return [Math.cos(angle) * 0.01, Math.sin(angle) * 0.01] as [number, number];
});
const analytic = {
  id: 'plate', revision: 1, units: 'm', version: 3, kind: 'plate-bore', workplane,
  width: 0.2, height: 0.1, thickness: 0.01, tolerance: 1e-7,
  bore: { id: 'bore', center: [0, 0], radius: 0.01 },
  chordError: 0.0001, maximumSegments: 128,
} satisfies NativeStepInput['definitions'][number]['recipe'];
const faceted = {
  id: 'plate', revision: 1, units: 'm', version: 2, workplane, tolerance: 1e-7,
  profile: {
    id: 'profile',
    outer: [[-0.1, -0.05], [0.1, -0.05], [0.1, 0.05], [-0.1, 0.05], [-0.1, -0.05]],
    holes: [{ id: 'bore', loop: [...vertices, vertices[0]] }],
  },
  extrusion: { id: 'extrude', distance: 0.01 }, pockets: [],
} satisfies NativeStepInput['definitions'][number]['recipe'];

await mkdir(out, { recursive: true });
for (const [name, recipe] of [['analytic', analytic], ['faceted', faceted]] as const) {
  const assembly: NativeStepInput = {
    version: 1, units: 'm', frame: 'right-handed-Y-up', id: `fabrication-${name}`, revision: 1,
    name: 'Tabletop plate fixture', definitions: [{ id: 'plate-definition', name: 'Plate', recipe }],
    nodes: [
      { id: 'assembly', name: 'Assembly', parentId: null, definitionId: null, position: [0, 0, 0], rotation: [0, 0, 0] },
      { id: 'plate-a', name: 'Plate', parentId: 'assembly', definitionId: 'plate-definition', position: [0, 0, 0], rotation: [0, 0, 0] },
      { id: 'plate-b', name: 'Plate', parentId: 'assembly', definitionId: 'plate-definition', position: [0.3, 0, 0], rotation: [0, 0, 0] },
    ],
  };
  const bundle = await nativeStepBundle(assembly, '2026-12-15T00:00:00Z');
  await writeFile(join(out, `${name}.step`), bundle.step);
  await writeFile(join(out, `${name}-recipe.json`), bundle.recipe);
  await writeFile(join(out, `${name}-manifest.json`), JSON.stringify(bundle.manifest, null, 2) + '\n');
}

const report = checkFabrication({
  units: 'mm',
  component: { id: 'fixture-panel', size: { width: 3000, length: 500, thickness: 18 },
    packedSize: { width: 1200, length: 500, thickness: 18 }, grain: 'none',
    allowedRotations: [0, 90], tolerance: { minus: 0.2, plus: 0.2 }, sequence: 2 },
  stock: { id: 'fixture-sheet', size: { width: 2440, length: 1220, thickness: 19 }, grain: 'length',
    cutAllowancePerEdge: 3, tolerance: { minus: 0.2, plus: 0.2 }, density: null },
  connection: { nominalGap: 0.6, tolerance: { minus: 0.6, plus: 0.6 }, minimumGap: 0.2 },
  access: { turn: { width: 1200, length: 1400 },
    tool: { clearDiameter: 14, requiredDiameter: 15, clearDepth: 30, requiredDepth: 35 } },
}, 0.027);
await writeFile(join(out, 'analytical-fit.json'), JSON.stringify(report, null, 2) + '\n');
