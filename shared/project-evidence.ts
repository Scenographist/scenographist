/**
 * Private evidence of one project (#545, #546, #551): its sources, what was
 * read in them, and who may use that. Never mixed with the public Knowledge
 * pages. docs/project-evidence.md explains the rules.
 */
import { z } from "zod";
import { referenceDecision, referenceDigest, type BriefReferenceAssertion } from "./brief-reference-evidence";

export const MAX_EVIDENCE_RESULTS = 20;
export const MAX_PINS = 20;
const operationId = z.string().uuid();
const words = z.string().trim().min(1).max(300);
const version = z.number().int().positive();
const text = z.string().trim().min(1).max(2000);

export const EVIDENCE_PURPOSES = ["planning", "display", "adaptation", "handoff", "training"] as const;
/** One use, spelled out. A decision covers exactly these three, and nothing wider. */
export const evidenceUse = z.object({
  purpose: z.enum(EVIDENCE_PURPOSES), audience: z.string().trim().min(1).max(80), venue: z.string().trim().min(1).max(80),
}).strict();
export type EvidenceUse = z.infer<typeof evidenceUse>;

export const newSource = z.object({ fileId: referenceDigest, name: z.string().trim().min(1).max(200).optional() }).strict();
export const replaceSource = z.object({ baseVersion: version, fileId: referenceDigest }).strict();
/** The brief's own decision without its id, so both mean the same thing. */
const decision = referenceDecision.omit({ id: true });
export const newEvidence = z.object({ operationId, sourceId: z.string().max(100), version, text, decision }).strict();
/** `version` says which version was looked at, so an answer about an old one cannot confirm a new one. */
export const reviewEvidence = z.object({ baseRevision: version, version, decision: z.enum(["confirm", "dismiss"]), rationale: words }).strict();
export const correctEvidence = z.object({ operationId, baseRevision: version, version, text, decision, rationale: words }).strict();
const revisions = z.object({ keep: version, drop: version }).strict();
/** One decision about two sizes that disagree: confirm `keep` and dismiss `drop`, both as they were when somebody looked at them. */
export const resolveEvidence = z.object({ keep: z.string().max(100), drop: z.string().max(100), baseRevisions: revisions, rationale: words }).strict()
  .refine((v) => v.keep !== v.drop, "Choose two different statements");
export const newApproval = evidenceUse.extend({
  version, outcome: z.enum(["approved", "changes-requested", "withdrawn"]), expiresAt: z.string().datetime().nullable(), note: words.optional(),
}).strict();
export const setPins = z.object({ pins: z.array(z.object({ sourceId: z.string().max(100), version }).strict()).max(MAX_PINS) }).strict()
  .refine((v) => new Set(v.pins.map((p) => p.sourceId)).size === v.pins.length, "Choose each source once");

/** ready: its file is here. missing: the file was deleted. withdrawn: its safety check was. */
export type SourceState = "ready" | "missing" | "withdrawn";
export interface EvidenceSource {
  id: string; name: string; version: number; fileId: string; state: SourceState;
  /** Address of the current file for its owner; null when it cannot be opened. */
  url: string | null; thumbnailUrl: string | null;
  createdAt: string; updatedAt: string;
  /** Statements read in an earlier version that nobody has looked at again. */
  needsReview: number;
}
export interface EvidenceApproval extends EvidenceUse {
  version: number; outcome: "approved" | "changes-requested" | "withdrawn"; expiresAt: string | null; note: string | null; createdAt: string;
  /** Still the decision that counts for this use, and not expired. */
  current: boolean;
}
export interface EvidenceItem {
  id: string; sourceId: string; version: number; text: string; decision: z.infer<typeof decision>;
  status: BriefReferenceAssertion["status"]; rationale: string | null; revision: number;
  /** The statement this one replaced. */
  corrects: string | null;
  createdAt: string; updatedAt: string;
}
export interface EvidenceSourceDetail extends EvidenceSource {
  versions: { version: number; fileId: string; createdAt: string }[];
  approvals: EvidenceApproval[];
  items: EvidenceItem[];
}
/** Where a statement comes from. `state` says whether it may still be relied on. */
export interface EvidenceCitation {
  evidenceId: string; sourceId: string; sourceName: string; version: number; digest: string;
  locator: z.infer<typeof decision>["locator"];
  state: "current" | "superseded" | "corrected" | "not-confirmed" | "missing" | "withdrawn";
  /** The statement that replaced it, when it was corrected. */
  replacedBy: string | null;
  url: string | null;
}
/** The citation of one statement, with the statement itself. */
export interface CitedEvidence extends EvidenceCitation { item: EvidenceItem }
export interface EvidenceConflict { evidence: [string, string]; axis: string; valuesMetres: number[]; outputs: string[] }
export interface EvidenceSearch {
  results: { item: EvidenceItem; citation: EvidenceCitation }[];
  /** There are more matches than fit. How many is not said. */
  more: boolean;
  conflicts: EvidenceConflict[];
  /** Chosen sources that were replaced since, so nothing of them was used. */
  outdatedPins: { sourceId: string; name: string; pinned: number; current: number }[];
}
