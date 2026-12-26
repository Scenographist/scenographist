import { z } from "zod";

export const referenceDigest = z.string().regex(/^[0-9a-f]{64}$/);
const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/);
const fraction = z.number().min(0).max(1);
const region = z.object({ left: fraction, top: fraction, right: fraction, bottom: fraction }).strict()
  .refine(box => box.right > box.left && box.bottom > box.top, "The reference region must have positive area");
export const briefReferenceLocator = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("pdf"), fileId: referenceDigest, page: z.number().int().min(1).max(10000), region }).strict(),
  z.object({ kind: z.literal("image"), fileId: referenceDigest, region }).strict(),
  z.object({ kind: z.literal("brief-text"), start: z.number().int().nonnegative().max(20000),
    end: z.number().int().positive().max(20000) }).strict(),
  z.object({ kind: z.literal("glb"), fileId: referenceDigest,
    frame: z.object({ up: z.literal("Y"), handedness: z.literal("right"), unit: z.literal("m") }).strict(),
    node: z.number().int().nonnegative().max(100000).optional() }).strict(),
]);
export type BriefReferenceLocator = z.infer<typeof briefReferenceLocator>;

const intent = z.discriminatedUnion("role", [
  z.object({ role: z.literal("dimension"), axis: z.enum(["width", "depth", "height"]),
    metres: z.number().positive().max(1000), metresPerUnit: z.number().positive().max(1000).nullable() }).strict(),
  z.object({ role: z.literal("palette"), description: z.string().trim().min(1).max(160) }).strict(),
  z.object({ role: z.literal("context"), description: z.string().trim().min(1).max(160) }).strict(),
]);
export const referenceDecision = z.object({
  id, locator: briefReferenceLocator, intent,
  outputIds: z.array(id).min(1).max(12),
  confidence: z.enum(["unverified", "designer-attested"]),
}).strict();

export type BriefReferenceAssertion = z.infer<typeof referenceDecision> & {
  digest: string;
  draftRevision: number;
  status: "suggested" | "needs-review" | "confirmed" | "dismissed";
  rationale?: string;
  /** Bounded prior source identities and decision rationale, never output bytes. */
  previous?: Array<{ digest: string; draftRevision: number; status: BriefReferenceAssertion["status"]; rationale?: string; locator: BriefReferenceLocator; intent: z.infer<typeof intent> }>;
};

export const briefReferenceEdit = z.object({
  baseVersion: z.number().int().positive(),
  mutationId: z.string().uuid(),
  change: z.discriminatedUnion("kind", [
    z.object({ kind: z.enum(["bind", "rebind"]), decision: referenceDecision }).strict(),
    z.object({ kind: z.literal("replace-file"), oldFileId: referenceDigest, newFileId: referenceDigest }).strict(),
    z.object({ kind: z.literal("review"), id, decision: z.enum(["confirm", "dismiss"]),
      rationale: z.string().trim().min(1).max(300) }).strict(),
    // One decision on a conflict: confirm `keep` and dismiss `drop` together.
    z.object({ kind: z.literal("resolve"), keep: id, drop: id,
      rationale: z.string().trim().min(1).max(300) }).strict(),
  ]),
}).strict();

export function referenceConflicts(assertions: BriefReferenceAssertion[]) {
  const active = assertions.filter(a => a.status !== "dismissed" && a.status !== "needs-review");
  return active.flatMap((a, index) => active.slice(index + 1).flatMap(b => {
    const left = a.intent, right = b.intent;
    if (left.role !== "dimension" || right.role !== "dimension" || left.axis !== right.axis
      || left.metresPerUnit === null || right.metresPerUnit === null || Math.abs(left.metres - right.metres) <= 0.0005) return [];
    const outputs = a.outputIds.filter(id => b.outputIds.includes(id));
    return outputs.length ? [{ assertions: [a.id, b.id], axis: left.axis, valuesMetres: [left.metres, right.metres], outputs }] : [];
  }));
}

/** The assertion's bounded history with its present source and decision added. */
export function withHistory(assertion: BriefReferenceAssertion) {
  const { draftRevision, rationale, status, digest, locator, intent } = assertion;
  return [...(assertion.previous ?? []).slice(-3),
    { digest, draftRevision, status, ...(rationale ? { rationale } : {}), locator, intent }];
}

export function supersedeReference(assertion: BriefReferenceAssertion, locator: BriefReferenceLocator, digest: string, revision: number): BriefReferenceAssertion {
  return { ...assertion, locator, digest, draftRevision: revision, status: "needs-review",
    confidence: "unverified", rationale: undefined,
    intent: assertion.intent.role === "dimension" ? { ...assertion.intent, metresPerUnit: null } : assertion.intent,
    previous: withHistory(assertion),
  };
}
