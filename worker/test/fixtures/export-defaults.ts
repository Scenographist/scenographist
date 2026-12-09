/** Pure, synthetic default-writer contract. Callers freeze Date at FIXED_DATE. */
import type { Scene } from '../../../shared/scene';
import fixture from '../../../tests/fixtures/exports/default-scene.json';
import { writeLayoutGlb } from '../../services/export/glb';
import { writeDxf } from '../../services/export/dxf';
import { writeIfc } from '../../services/export/ifc';
import { writeRootUsda, writeLayoutUsda, writeAssetsUsda } from '../../services/export/usda';
import { stagePlanPdf, stageSectionPdf, filmPlanPdf } from '../../../shared/export/plans';
import { rigMvr } from '../../../shared/export/mvr';
export const FIXED_DATE = '2026-12-08T00:00:00.000Z';
export const defaultScene = fixture as Scene;
export async function defaultExportFiles(): Promise<Record<string, Uint8Array>> {
  const encode = (text: string) => new TextEncoder().encode(text);
  let counter = 0;
  return {
    'engine/scene.glb': writeLayoutGlb(defaultScene),
    'stage/layout.dxf': encode(writeDxf(defaultScene)),
    'bim/scene.ifc': encode(writeIfc(defaultScene, FIXED_DATE)),
    'previs/scene.usda': encode(writeRootUsda(defaultScene)),
    'previs/layout.usda': encode(writeLayoutUsda(defaultScene)),
    'previs/assets.usda': encode(writeAssetsUsda(defaultScene)),
    'stage/ground-plan.pdf': await stagePlanPdf(defaultScene),
    'stage/section.pdf': await stageSectionPdf(defaultScene),
    'previs/plan.pdf': await filmPlanPdf(defaultScene),
    'stage/rig.mvr': rigMvr(defaultScene, { uuid: () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}` }),
  };
}
