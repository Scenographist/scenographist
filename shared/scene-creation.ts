import { z } from 'zod';
import { axesSchema } from './assumed-sizes';
import { boundsSchema, disciplineSchema, validateScene, type Scene, type SceneObject } from './scene';
import { layoutBreakdown, normalizeBreakdownRows } from './breakdown';
import { deterministicBreakdown, THREE_ROOM_BRIEF } from './deterministic-breakdown';
import { formatLengthIn } from './units';
import { HARBOUR_LIGHT_SIZE, harbourLight } from './harbour-light';

/** Free samples a creation request can name. Each is fixed content laid out on
 * the server: no model call, no credits, no assets. */
export const FREE_SAMPLES = {
  'harbour-light': {
    label: 'Harbour light exhibition',
    summary: 'Arrival, Archive and Reveal, one route, three stops',
  },
  /** The sample before Harbour light. No longer offered; still accepted, so a
   * request stored or sent before the change completes as it was asked. */
  'three-room': {
    label: 'Three-room exhibition',
    summary: 'Entrance, Projection and Quiet exit as measured room boxes',
  },
} as const;
export type FreeSample = keyof typeof FREE_SAMPLES;
/** The one sample the app offers. */
export const CURRENT_SAMPLE = 'harbour-light' satisfies FreeSample;

/** The longest brief kept with a scene, as for a breakdown. */
export const MAX_BRIEF_LENGTH = 20_000;
/** What a manual breakdown started without a brief carries in its place. */
export const NO_BRIEF_TEXT = 'Manual scene elements';

/** The room a blank scene gets where neither the person nor the project gave a size. */
export const DEFAULT_SCENE_BOUNDS: Scene['bounds'] = { width: 24, depth: 18, height: 12 };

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
  bounds: boundsSchema.default(DEFAULT_SCENE_BOUNDS),
  /** Start from a free sample instead of an empty plan (#353). */
  sample: z.enum(Object.keys(FREE_SAMPLES) as [FreeSample, ...FreeSample[]]).optional(),
  /** The brief the scene was started from (#362), kept whole with the caller's
   * own creation receipt: never in the scene, its takes, shares or exports. */
  brief: z.string().max(MAX_BRIEF_LENGTH).refine(text => !!text.trim(), 'The brief is empty').optional(),
  /** The bounds nobody gave: the page filled them in. The server marks those that
   * are its own default (docs/scene-foundation.md, Assumed sizes); a sample gets no marks. */
  assumedBounds: axesSchema.optional(),
}).strict();
export type SceneCreation = z.infer<typeof sceneCreationSchema>;

/** POST /api/takes/:id/scene: start a separate scene from a take. The take's own
 * scene does not change, and the new one is in the same project. */
export const sceneFromTakeSchema = z.object({
  requestId: z.uuid(),
  title: z.string().trim().min(1).max(200),
}).strict();
export type SceneFromTake = z.infer<typeof sceneFromTakeSchema>;

/** GET /api/scenes/:id/brief: the text the scene was started from, for its owner only. */
export interface SceneBrief { brief: string | null }
/** Set to "1" on GET /api/scenes/:id when that scene has a brief, so opening Studio
 * asks nothing more. A header, not a field: the scene document is what takes, reviews
 * and exports copy, and it must not mention the brief. */
export const SCENE_HAS_BRIEF_HEADER = 'X-Scene-Has-Brief';

/** The account the page shows, sent with a brief. A second tab can sign this browser in
 * to another account, whose cookie the request then carries: without this, a brief
 * typed in one account would be saved in the other. Nothing is written on a mismatch. */
export const SHOWN_ACCOUNT_HEADER = 'X-Shown-Account';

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

function threeRooms(bounds: Scene['bounds']): SceneObject[] {
  const rows = normalizeBreakdownRows(deterministicBreakdown(THREE_ROOM_BRIEF).rows, THREE_ROOM_BRIEF, bounds);
  return spaced(layoutBreakdown(rows, bounds).objects.map(o => ({ ...o, provenance: 'exact' as const })), bounds);
}

/** The sample's objects and settings inside the requested bounds, or an error
 * naming why they do not fit. Deterministic, so a replay builds the same scene. */
export function sampleContent(sample: FreeSample, bounds: Scene['bounds']): Pick<Scene, 'objects' | 'settings'> {
  if (sample === 'harbour-light' && (['width', 'depth', 'height'] as const).some(axis => bounds[axis] < HARBOUR_LIGHT_SIZE[axis])) {
    const { width, depth, height } = HARBOUR_LIGHT_SIZE;
    throw new Error(`${FREE_SAMPLES[sample].label} needs a scene of at least ${[width, depth, height].map(v => formatLengthIn(v)).join(' × ')}; enlarge the scene or start blank`);
  }
  const content = sample === 'harbour-light' ? harbourLight(bounds) : { objects: threeRooms(bounds), settings: {} };
  const violations = validateScene({ id: 'sample', projectId: 'sample', title: 'Sample', discipline: 'stage', revision: 0, bounds, ...content });
  if (violations.length) throw new Error('The sample does not fit these scene dimensions; enlarge the scene or start blank');
  return content;
}
