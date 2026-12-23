import { z } from 'zod';
import { boundsSchema, disciplineSchema, validateScene, type Scene, type SceneObject } from './scene';
import { layoutBreakdown, normalizeBreakdownRows } from './breakdown';
import { deterministicBreakdown, THREE_ROOM_BRIEF } from './deterministic-breakdown';

/** Free samples the creation sheet can start from. Each is a fixed explicit
 * recipe laid out on the server: no model call, no credits, no assets. */
export const FREE_SAMPLES = {
  'three-room': {
    label: 'Three-room exhibition',
    summary: 'Entrance, Projection and Quiet exit as measured room boxes',
    brief: THREE_ROOM_BRIEF,
  },
} as const;
export type FreeSample = keyof typeof FREE_SAMPLES;

/** Free authoring only: callers cannot select a subscription tier or a model. */
export const sceneCreationSchema = z.object({
  requestId: z.uuid(),
  project: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('existing'), id: z.string().min(1).max(100) }).strict(),
    z.object({ kind: z.literal('new'), title: z.string().trim().min(1).max(200),
      category: z.enum(['set-design', 'stage-design', 'film-scenography', 'interior-design', 'architecture-concept']) }).strict(),
  ]),
  title: z.string().trim().min(1).max(200),
  discipline: disciplineSchema,
  bounds: boundsSchema.default({ width: 24, depth: 18, height: 12 }),
  /** Start from a free sample instead of an empty plan (#353). */
  sample: z.enum(Object.keys(FREE_SAMPLES) as [FreeSample, ...FreeSample[]]).optional(),
}).strict();
export type SceneCreation = z.infer<typeof sceneCreationSchema>;

/** What the server knows of a creation request whose reply was lost (#543):
 * GET /api/scene-creations/:requestId. */
export const creationOutcomeSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('saved'), scene: z.object({ id: z.string(), projectId: z.string(), title: z.string() }) }),
  /** It was saved, and its scene has been deleted since. */
  z.object({ state: z.literal('deleted') }),
]);
export type CreationOutcome = z.infer<typeof creationOutcomeSchema>;
/** The 404 for no committed creation names the caller's own account: the page
 * may still show another one than the browser is now signed in to. */
export const absentCreationSchema = z.object({ details: z.object({ account: z.string() }) });

/** The sample's objects laid out inside the requested bounds, or an error
 * naming why they do not fit. Deterministic, so a replay builds the same scene. */
export function sampleObjects(sample: FreeSample, bounds: Scene['bounds']): SceneObject[] {
  const { brief } = FREE_SAMPLES[sample];
  const rows = normalizeBreakdownRows(deterministicBreakdown(brief).rows, brief, bounds);
  const objects: SceneObject[] = layoutBreakdown(rows, bounds).objects.map(o => ({ ...o, provenance: 'exact' as const }));
  const violations = validateScene({ id: 'sample', projectId: 'sample', title: 'Sample', discipline: 'stage', revision: 0, settings: {}, bounds, objects });
  if (violations.length) throw new Error('The sample does not fit these scene dimensions; enlarge the scene or start blank');
  return objects;
}
