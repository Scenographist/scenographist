/** Reconstruction recipe `native-calibrated-box-fit@1` (#31): boxes from one calibrated photo's masks, by geometry alone. No model. */
import { fitAll, type Camera } from '../../shared/reconstruction/fit';
import { fitOutput, type MaskMeta } from '../../shared/reconstruction/integration';

export interface FitParams { camera: Camera; masks: MaskMeta[]; takeId: string; takeDigest: string; projectId?: string; sceneRevision?: number }
export function fitMasks(packed: Uint8Array, p: FitParams, inputs: { name: string; sha256: string }[]) {
  if (!Array.isArray(p.masks) || !p.masks.length || p.masks.length > 64) throw new Error('Give 1 to 64 masks');
  let end = 0;
  const masks = p.masks.map(m => {
    if (m.offset !== end || !Number.isSafeInteger(m.width * m.height) || m.width < 1 || m.height < 1) throw new Error(`Mask ${m.id} is not packed after the one before it`);
    end += m.width * m.height;
    return { id: m.id, label: m.label, width: m.width, height: m.height, bits: packed.slice(m.offset, end), ...(m.confidence === undefined ? {} : { confidence: m.confidence }) };
  });
  if (end !== packed.length) throw new Error(`Masks describe ${end} bytes; the input has ${packed.length}`);
  const { fitted, unfitted } = fitAll(p.camera, masks);
  return { evidence: 'cpu-reference' as const, ...fitOutput({ projectId: p.projectId ?? null, takeId: p.takeId, takeDigest: p.takeDigest, sceneRevision: p.sceneRevision ?? null, inputs }, fitted, unfitted) };
}
