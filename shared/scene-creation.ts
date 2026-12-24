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

/** The longest brief kept with a scene, as for a breakdown. */
export const MAX_BRIEF_LENGTH = 20_000;
/** What a manual breakdown started without a brief carries in its place. */
export const NO_BRIEF_TEXT = 'Manual scene elements';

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
  /** The brief the scene was started from (#362), kept whole with the caller's
   * own creation receipt: never in the scene, its takes, shares or exports. */
  brief: z.string().max(MAX_BRIEF_LENGTH).refine(text => !!text.trim(), 'The brief is empty').optional(),
}).strict();
export type SceneCreation = z.infer<typeof sceneCreationSchema>;

/** GET /api/scenes/:id/brief: the text the scene was started from, for its owner only. */
export interface SceneBrief { brief: string | null }
/** Set to "1" on GET /api/scenes/:id when that scene has a brief, so opening Studio
 * asks nothing more. A header, not a field: the scene document is what takes, reviews
 * and exports copy, and it must not mention the brief. */
export const SCENE_HAS_BRIEF_HEADER = 'X-Scene-Has-Brief';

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

const SAMPLE_GAP = 1;
/** Every room keeps a clear metre on all sides where the scene has it, so the
 * first edit a newcomer is asked to make, a longer room, is one that saves
 * (#362). A size grows both ways from a room's centre, and rooms packed into the
 * scene's corner had nowhere to grow. */
function spaced(objects: SceneObject[], bounds: Scene['bounds']): SceneObject[] {
  const back = (o: SceneObject) => o.position.z - o.size.depth / 2;
  // A narrow scene wraps the rooms into rows: leave that packing alone.
  if (objects.some(o => Math.abs(back(o) - back(objects[0])) > 1e-7)) return objects;
  const total = objects.reduce((sum, o) => sum + o.size.width, 0);
  const depth = Math.max(...objects.map(o => o.size.depth));
  const gap = Math.max(0, Math.min(SAMPLE_GAP, (bounds.width - total) / (objects.length + 1)));
  let x = -(total + gap * (objects.length - 1)) / 2;
  return objects.map(o => {
    const position = { ...o.position, x: x + o.size.width / 2, z: (o.size.depth - depth) / 2 };
    x += o.size.width + gap;
    return { ...o, position };
  });
}

/** The sample's objects laid out inside the requested bounds, or an error
 * naming why they do not fit. Deterministic, so a replay builds the same scene. */
export function sampleObjects(sample: FreeSample, bounds: Scene['bounds']): SceneObject[] {
  const { brief } = FREE_SAMPLES[sample];
  const rows = normalizeBreakdownRows(deterministicBreakdown(brief).rows, brief, bounds);
  const objects = spaced(layoutBreakdown(rows, bounds).objects.map(o => ({ ...o, provenance: 'exact' as const })), bounds);
  const violations = validateScene({ id: 'sample', projectId: 'sample', title: 'Sample', discipline: 'stage', revision: 0, settings: {}, bounds, objects });
  if (violations.length) throw new Error('The sample does not fit these scene dimensions; enlarge the scene or start blank');
  return objects;
}
