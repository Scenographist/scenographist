import { z } from 'zod';
import { canonicalJson, sha256Hex } from '../export/take-publication';
import { experiencePolygonSchema } from '../lens/experience/schema';
import { routeVenueViolations, savedExperienceSchema, type SavedExperiencePlan } from '../lens/experience/saved';

export const fieldId = z.string().regex(/^[a-zA-Z0-9_-]{1,96}$/);
export const digest = z.string().regex(/^[0-9a-f]{64}$/);
export const instant = z.string().datetime({ offset: true });
export const note = z.string().trim().min(1).max(2000);
export const takePin = z.object({ projectId: fieldId, takeId: fieldId, revision: z.number().int().nonnegative(), sha256: digest }).strict();
export type TakePin = z.infer<typeof takePin>;
export const hashRecord = (value: unknown) => sha256Hex(canonicalJson(value));

const envelope = experiencePolygonSchema;
const equipment = z.record(fieldId, fieldId.nullable());
const language = z.string().regex(/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8}){0,6}$/);
const date = z.string().date();
const scopeFields = z.object({ envelope, equipment, language, deliveryDate: date }).strict();
const masterSchema = scopeFields.extend({ version: z.literal(1), take: takePin }).strict();
const variantSchema = z.object({
  version: z.literal(1), id: fieldId, baseDigest: digest, overrides: scopeFields.partial(),
}).strict();
type VenueOverride = z.infer<typeof variantSchema>['overrides'];
export type VenueField = keyof VenueOverride;
const fields = ['envelope', 'equipment', 'language', 'deliveryDate'] as const satisfies readonly VenueField[];
const rechecks: Record<VenueField, string[]> = {
  envelope: ['route', 'sightline'], equipment: ['av', 'conservation'],
  language: ['captions', 'graphics'], deliveryDate: ['delivery'],
};

/** Local overrides stay attached to the reviewed master bytes. */
export async function previewVenue(masterInput: unknown, variantInput: unknown, plan: SavedExperiencePlan) {
  const master = masterSchema.parse(masterInput);
  const variant = variantSchema.parse(variantInput);
  const masterDigest = await hashRecord(master);
  if (masterDigest !== variant.baseDigest) return { status: 'review_master' as const, masterDigest };
  const effective = { ...master, ...variant.overrides,
    equipment: { ...master.equipment, ...variant.overrides.equipment } };
  const changed = fields.filter(key => canonicalJson(effective[key]) !== canonicalJson(master[key]));
  const venuePlan = savedExperienceSchema.parse({ ...plan, venue: effective.envelope });
  return {
    status: 'ready' as const, masterDigest, venueDigest: await hashRecord({ masterDigest, variant, plan: venuePlan }),
    effective, changed, recheck: Array.from(new Set(changed.flatMap(key => rechecks[key]))).sort(),
    routeViolations: routeVenueViolations(venuePlan),
    orderedVisits: venuePlan.routes.map(({ id, stopIds, zoneIds }) => ({ id, stopIds, zoneIds })),
    missingEquipment: Object.entries(effective.equipment).filter(([, model]) => model === null).map(([slot]) => slot).sort(),
  };
}

export const photograph = z.object({
  sha256: digest, size: z.number().int().min(1).max(20 * 1024 * 1024), type: z.enum(['image/jpeg', 'image/png', 'image/webp']),
}).strict();
export const findingRecord = z.object({
  version: z.literal(1), id: fieldId, venueId: fieldId, source: takePin, subject: fieldId,
  measured: z.object({ value: z.number().finite(), unit: z.enum(['m', 'mm', 'lx', 's', 'dBA']) }).strict(),
  observation: note, assignee: fieldId, due: date, photo: photograph,
}).strict();
export type Finding = z.infer<typeof findingRecord>;
export type PendingFinding = { finding: Finding; bytes: Uint8Array };
export const findingAcknowledgement = z.object({ id: fieldId, payloadSha256: digest }).strict();

/** A transactionally implemented server port must check current access for each write.
 * submit uses (project, finding ID) as a conditional key and returns the existing
 * acknowledgement only when the payload digest agrees. Same ID + different payload is a conflict.
 */
export interface FindingSync {
  canWrite(projectId: string): Promise<boolean>;
  uploadPhoto(projectId: string, photo: Finding['photo'], bytes: Uint8Array): Promise<void>;
  submit(finding: Finding, payloadSha256: string): Promise<z.infer<typeof findingAcknowledgement>>;
}

export async function pinPendingFinding(entry: PendingFinding) {
  const finding = findingRecord.parse(entry.finding);
  const bytes = Uint8Array.from(entry.bytes);
  if (bytes.byteLength !== finding.photo.size || await sha256Hex(bytes) !== finding.photo.sha256)
    throw new Error('Finding photo does not match its recorded identity');
  return { finding, bytes, payloadSha256: await hashRecord(finding) };
}

/** Caller retains the durable pending entry until a matching acknowledgement is returned. */
export async function syncFinding(entry: PendingFinding, port: FindingSync) {
  const { finding, bytes, payloadSha256 } = await pinPendingFinding(entry);
  if (!await port.canWrite(finding.source.projectId)) return { status: 'denied' as const };
  await port.uploadPhoto(finding.source.projectId, finding.photo, bytes);
  if (!await port.canWrite(finding.source.projectId)) return { status: 'denied' as const };
  const ack = findingAcknowledgement.parse(await port.submit(finding, payloadSha256));
  if (ack.id !== finding.id || ack.payloadSha256 !== payloadSha256) throw new Error('Finding acknowledgement does not match its payload');
  return { status: 'recorded' as const, ack };
}

export function compareFinding(findingInput: unknown, targetInput: unknown) {
  const finding = findingRecord.parse(findingInput);
  const target = takePin.parse(targetInput);
  if (finding.source.projectId !== target.projectId) throw new Error('Finding belongs to another project');
  return { finding, target, needsReview: canonicalJson(finding.source) !== canonicalJson(target) };
}

const reviewContext = z.object({
  luminaire: digest, duration: digest, audience: digest, room: digest, brief: digest,
}).strict();
type ReviewContext = z.infer<typeof reviewContext>;
const findingKinds = ['illumination', 'exposure', 'acoustics', 'route', 'visitor-access'] as const;
const reviewDependencies: Record<typeof findingKinds[number], (keyof ReviewContext)[]> = {
  illumination: ['luminaire', 'room', 'brief'], exposure: ['luminaire', 'duration', 'room', 'brief'],
  acoustics: ['room', 'audience', 'brief'], route: ['room', 'audience', 'brief'],
  'visitor-access': ['room', 'audience', 'brief'],
};
const reviewRecord = z.object({
  version: z.literal(1), id: fieldId, venueId: fieldId, source: takePin,
  kind: z.enum(findingKinds), context: reviewContext, conditions: note, observations: note,
  reviewer: z.object({ ref: fieldId, authority: note, qualificationEvidence: digest }).strict().nullable(),
  method: z.enum(['estimated', 'predicted', 'measured', 'witnessed']),
  criterion: z.object({ threshold: z.number().finite().nonnegative(), observed: z.number().finite().nonnegative(), unit: z.enum(['lx', 'lx-h', 'dBA', 's', 'm']), comparison: z.enum(['at-most', 'at-least']) }).strict().nullable(),
  disposition: z.enum(['pending', 'changes_requested', 'accepted']),
  expiresAt: instant, rationale: note, evidence: digest.nullable(),
}).strict().superRefine((record, ctx) => {
  const units: Record<typeof findingKinds[number], string[]> = {
    illumination: ['lx'], exposure: ['lx-h'], acoustics: ['dBA', 's'], route: ['m', 's'], 'visitor-access': ['m', 's'],
  };
  if (record.criterion && !units[record.kind].includes(record.criterion.unit))
    ctx.addIssue({ code: 'custom', path: ['criterion', 'unit'], message: 'Threshold unit must match the evidence kind' });
});

/** A reviewed observation can inform a decision. It does not clear a venue. */
export function reviewForVenue(input: unknown, scope: { id: string; source: TakePin; context: ReviewContext }, now: Date) {
  const record = reviewRecord.parse(input);
  const changed = reviewDependencies[record.kind].filter(key => record.context[key] !== scope.context[key]);
  const expired = !Number.isFinite(now.valueOf()) || Date.parse(record.expiresAt) <= now.valueOf();
  const wrongVenue = record.venueId !== scope.id || record.source.projectId !== scope.source.projectId;
  const wrongTake = record.source.revision === scope.source.revision && canonicalJson(record.source) !== canonicalJson(scope.source);
  const criterion = record.criterion;
  const withinLimit = criterion === null ? null : criterion.comparison === 'at-most'
    ? criterion.observed <= criterion.threshold : criterion.observed >= criterion.threshold;
  let status: 'pending' | 'observed' | 'changes_requested' | 'stale' = 'pending';
  if (wrongVenue || wrongTake || changed.length || expired || record.source.revision > scope.source.revision) status = 'stale';
  else if (record.disposition === 'changes_requested' || withinLimit === false) status = 'changes_requested';
  else if (record.disposition === 'accepted' && criterion && record.reviewer && record.evidence
    && (record.method === 'witnessed' || record.method === 'measured')) status = 'observed';
  return { record, status, changed, withinLimit, source: record.source };
}

const accessPlan = z.object({
  version: z.literal(1), silentEquivalent: note.nullable(), seatedAlternative: note.nullable(),
  quietRouteId: fieldId.nullable(), assistedAlternative: note.nullable(),
  session: z.object({
    queueSeconds: z.number().int().nonnegative(), engagementSeconds: z.number().int().nonnegative(),
    consented: z.boolean(),
    observations: z.object({ missedCues: z.number().int().nonnegative(), optOuts: z.number().int().nonnegative(), fatigueReports: z.number().int().nonnegative() }).strict().nullable(),
  }).strict().nullable(),
}).strict().refine(plan => !plan.session?.observations || plan.session.consented, { message: 'Study observations require consent' });

export function assessVisitorAccess(input: unknown, routeIds: readonly string[]) {
  const plan = accessPlan.parse(input);
  const missing = [
    !plan.silentEquivalent && 'silent equivalent',
    !plan.seatedAlternative && 'seated alternative',
    (!plan.quietRouteId || !routeIds.includes(plan.quietRouteId)) && 'quiet route',
    !plan.assistedAlternative && 'assisted alternative',
  ].filter(Boolean);
  return { plan, missing };
}
