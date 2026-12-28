import { z } from 'zod';
import { cadPartSchema } from '../cad-part';
import { analyticCadSchema } from './analytic';
import { planarCadSchema } from './planar';

export const CAD_KIND = 'native-cad';
export const savedCadRecipeSchema = z.union([cadPartSchema, planarCadSchema, analyticCadSchema]);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const coordinate = z.number().finite().min(-1e4).max(1e4);
export const savedCadParamsSchema = z.object({
  contract: z.literal('scenographist.saved-cad/v1'),
  recipe: savedCadRecipeSchema,
  recipeSha256: digest,
  meshSha256: digest,
  featureIds: z.array(z.string().min(1).max(160)).min(1).max(640),
  evaluator: z.string().min(1).max(100),
  operationId: id,
  volumeM3: z.number().finite().positive(),
  displayCenterM: z.tuple([coordinate, coordinate, coordinate]),
  units: z.literal('m'),
  fidelity: z.literal('unreviewed'),
  provenance: z.enum(['authored', 'assumed']),
}).strict();
export type SavedCadParams = z.infer<typeof savedCadParamsSchema>;

const applyBase = {
  operationId: id,
  baseRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  objectId: z.string().min(1).max(100).optional(),
  position: z.object({ x: coordinate, y: coordinate, z: coordinate }).strict().optional(),
};
export const cadApplySchema = z.union([
  z.object({ ...applyBase, spec: savedCadRecipeSchema }).strict(),
  z.object({ ...applyBase, objectId: z.string().min(1).max(100), restoreOperationId: id }).strict(),
]);
export type CadApplyInput = z.infer<typeof cadApplySchema>;
export interface CadApplyReceipt {
  operationId: string;
  objectId: string;
  sceneRevision: number;
  params: SavedCadParams;
  /** Digest of the shape alone. The recipe digest also covers the revision and how fine the mesh is; the mesh digest covers
   * only the triangles. Kept here and not in the object, whose fields an earlier release checks exactly. Absent before #382. */
  shapeSha256?: string;
}

/** A recipe without what does not change its shape. */
export function cadShape(recipe: SavedCadParams['recipe']) {
  const { revision: _revision, chordError: _chordError, maximumSegments: _maximumSegments, ...shape } = recipe as SavedCadParams['recipe'] & Record<'revision' | 'chordError' | 'maximumSegments', unknown>;
  return shape;
}
