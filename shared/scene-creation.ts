import { z } from 'zod';
import { boundsSchema, disciplineSchema } from './scene';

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
}).strict();
export type SceneCreation = z.infer<typeof sceneCreationSchema>;
