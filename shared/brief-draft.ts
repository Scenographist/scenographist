/**
 * #134: a project's brief draft, saved on the server so a returning designer
 * reopens it after a browser restart. Owner-only, compare-and-set by version.
 * See docs/brief-drafts.md.
 */
import { z } from "zod";
import type { BriefReferenceAssertion, referenceConflicts } from "./brief-reference-evidence";
import { boundsSchema, disciplineSchema } from "./scene";

/**
 * A reference the draft keeps. The server resolves each one to an owner-scoped
 * R2 key itself; a client-supplied URL or key outside the owner's space is
 * never trusted.
 * - `asset`: a key returned by POST /api/assets (today's breakdown references).
 * - `file`: a project file (#152/#173) by its SHA-256 id, resolved under the
 *   draft's own project only.
 */
export const draftReferenceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("asset"), key: z.string().min(1).max(1024) }).strict(),
  z.object({ kind: z.literal("file"), fileId: z.string().regex(/^[0-9a-f]{64}$/) }).strict(),
]);
export type DraftReference = z.infer<typeof draftReferenceSchema>;

const optionalText = z.string().max(500).optional();
/** The optional structured fields. Every one may stay empty. */
export const briefFieldsSchema = z
  .object({
    audience: optionalText,
    /** Display units only; dimensions are always stored in metres. */
    units: z.enum(["m", "ft"]).optional(),
    dwell: optionalText,
    access: optionalText,
    deliverables: optionalText,
  })
  .strict();
export type BriefFields = z.infer<typeof briefFieldsSchema>;

export const MAX_DRAFT_REFERENCES = 6;

/** PUT body. `baseVersion` is 0 to create; `mutationId` makes a retry safe. */
export const putBriefDraftSchema = z
  .object({
    baseVersion: z.number().int().min(0),
    mutationId: z.string().min(8).max(100),
    brief: z.string().max(20000),
    discipline: disciplineSchema.nullable(),
    references: z.array(draftReferenceSchema).max(MAX_DRAFT_REFERENCES),
    /** Today's "fixed dimensions" toggle; absent when off. */
    fixedDimensions: boundsSchema.optional(),
    fields: briefFieldsSchema.default({}),
  })
  .strict();
export type PutBriefDraft = z.infer<typeof putBriefDraftSchema>;

export interface BriefDraftReference {
  ref: DraftReference;
  /** "missing" when the upload or file was deleted after the draft saved it. */
  status: "ready" | "missing";
  /** Owner-scoped R2 key for POST /api/breakdowns, present when ready. */
  key: string | null;
}

export interface BriefDraft {
  projectId: string;
  version: number;
  brief: string;
  discipline: z.infer<typeof disciplineSchema> | null;
  references: BriefDraftReference[];
  fixedDimensions?: z.infer<typeof boundsSchema>;
  fields: BriefFields;
  updatedAt: string;
  assertions?: BriefReferenceAssertion[];
  assertionConflicts?: ReturnType<typeof referenceConflicts>;
}

/** Empty strings and whitespace are the same as an absent field. */
export function normalizeFields(fields: BriefFields): BriefFields {
  const out: BriefFields = {};
  for (const [k, v] of Object.entries(fields) as [keyof BriefFields, string | undefined][]) {
    const t = v?.trim();
    if (t) (out as Record<string, string>)[k] = t;
  }
  return out;
}

export const hasFields = (fields: BriefFields) => Object.keys(normalizeFields(fields)).length > 0;

/**
 * The POST /api/breakdowns body a draft submits. With every optional field
 * empty it is exactly today's body, so the breakdown flow is unchanged.
 * Optional fields are not sent to the breakdown model here: where they land in
 * the scene waits on the signed First project design.
 */
export function breakdownRequestFromDraft(draft: BriefDraft) {
  return {
    projectId: draft.projectId,
    brief: draft.brief,
    discipline: draft.discipline,
    referenceKeys: draft.references.filter((r) => r.status === "ready").map((r) => r.key!),
    ...(draft.fixedDimensions ? { fixedDimensions: draft.fixedDimensions } : {}),
  };
}
