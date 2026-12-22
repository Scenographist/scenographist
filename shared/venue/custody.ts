import { z } from 'zod';
import { sha256Hex } from '../export/take-publication';
import { digest, fieldId, hashRecord, instant, note, takePin } from './operations';

const component = z.object({
  id: fieldId, path: z.string().max(180).regex(/^[A-Za-z0-9_-][A-Za-z0-9_.-]*(\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*$/),
  bytes: z.number().int().nonnegative().max(1024 * 1024 * 1024), sha256: digest,
  dependencies: z.array(fieldId).max(100), installNotes: note, installationChecks: z.array(fieldId).max(80),
}).strict();
const inventorySchema = z.object({
  version: z.literal(1), source: takePin, migration: z.object({ from: z.literal(1), instructions: note }).strict(),
  items: z.array(component).min(1).max(1000),
}).strict();
const accessSchema = z.object({
  version: z.literal(1), projectId: fieldId, manifestSha256: digest, generation: z.number().int().positive(),
  expiresAt: instant, items: z.record(fieldId, z.object({
    status: z.enum(['approved', 'unknown', 'embargoed', 'withdrawn']),
    evidence: digest.nullable(), notification: z.enum(['recorded', 'unresolved', 'not_distributed']),
  }).strict()),
}).strict();

/** Restore from caller-supplied local bytes. Retain one disposition per stable component. */
export async function restoreTour(input: unknown, expectedDigest: string, files: ReadonlyMap<string, Uint8Array>,
  substitutions: ReadonlyMap<string, string> = new Map()) {
  const inventory = inventorySchema.parse(input);
  if (await hashRecord(inventory) !== digest.parse(expectedDigest)) throw new Error('Inventory does not match the frozen digest');
  const items = new Map(inventory.items.map(item => [item.id, item]));
  const paths = new Set(inventory.items.map(item => item.path.toLowerCase()));
  if (items.size !== inventory.items.length || paths.size !== inventory.items.length) throw new Error('Duplicate component or portable path');
  const expectedPaths = new Set(inventory.items.map(item => item.path));
  if (Array.from(files.keys()).some(path => !expectedPaths.has(path))) throw new Error('Unexpected local file');
  if (Array.from(substitutions).some(([id, replacement]) => !items.has(id) || !fieldId.safeParse(replacement).success || replacement === id))
    throw new Error('Unknown or invalid substitution');

  type Result = { id: string; status: 'verified' | 'hold' | 'substitution'; reasons: string[]; recheck: string[] };
  const results = new Map<string, Result>();
  const visiting = new Set<string>();
  async function verify(id: string): Promise<Result> {
    const previous = results.get(id);
    if (previous) return previous;
    const item = items.get(id);
    if (!item || visiting.has(id)) throw new Error('Inventory dependency is missing or cyclic');
    visiting.add(id);
    const bytes = files.get(item.path);
    const replacement = substitutions.get(id);
    const reasons: string[] = [];
    if (!bytes) reasons.push('missing file');
    else if (bytes.byteLength !== item.bytes || await sha256Hex(bytes) !== item.sha256) reasons.push('file fixity differs');
    const recheck = new Set<string>(replacement ? item.installationChecks : []);
    for (const dependency of item.dependencies) {
      const reviewed = await verify(dependency);
      if (reviewed.status !== 'verified') {
        reasons.push(`dependency ${dependency} requires review`);
        for (const check of [...reviewed.recheck, ...item.installationChecks]) recheck.add(check);
      }
    }
    if (replacement) reasons.push(`substitution ${replacement} requires review`);
    const result: Result = { id, status: replacement ? 'substitution' : reasons.length ? 'hold' : 'verified',
      reasons, recheck: Array.from(recheck).sort() };
    results.set(id, result);
    visiting.delete(id);
    return result;
  }
  // Sequential post-order traversal permits shared dependencies without a false cycle.
  for (const id of Array.from(items.keys())) await verify(id);
  const rows = inventory.items.map(({ id }) => results.get(id)!);
  return { inventory, rows, ready: rows.every(row => row.status === 'verified') };
}

/** The caller supplies current, authenticated policy and the minimum accepted generation.
 * A disconnected copy can be inspected for fixity but cannot assert authority for new distribution. */
export function distributionHolds(input: unknown, wanted: { projectId: string; manifestSha256: string; componentIds: string[]; minimumGeneration: number },
  now: Date) {
  const policy = accessSchema.safeParse(input);
  if (!policy.success || policy.data.projectId !== wanted.projectId || policy.data.manifestSha256 !== wanted.manifestSha256
    || !Number.isSafeInteger(wanted.minimumGeneration) || wanted.minimumGeneration < 1 || policy.data.generation < wanted.minimumGeneration
    || !Number.isFinite(now.valueOf()) || Date.parse(policy.data.expiresAt) <= now.valueOf()) {
    return wanted.componentIds.map(id => ({ id, reason: 'current distribution policy unavailable', notification: 'unresolved' }));
  }
  return wanted.componentIds.flatMap(id => {
    const grant = Object.hasOwn(policy.data.items, id) ? policy.data.items[id] : undefined;
    return grant?.status === 'approved' && grant.evidence ? [] : [{ id,
      reason: grant?.status === 'approved' ? 'approval evidence unavailable' : grant?.status ?? 'unknown',
      notification: grant?.notification ?? 'unresolved' }];
  });
}

const receipt = z.object({
  id: fieldId, componentId: fieldId, venueId: fieldId, at: instant,
  state: z.enum(['installed', 'returned', 'planned_reuse', 'reused', 'unknown']),
  destination: fieldId.nullable(), evidence: digest.nullable(), measuredQuantity: z.number().int().positive().nullable(),
}).strict().superRefine((row, ctx) => {
  if ((row.state === 'returned' || row.state === 'reused') && (!row.destination || !row.evidence))
    ctx.addIssue({ code: 'custom', message: 'Return and actual reuse require a destination receipt' });
  if (row.measuredQuantity !== null && (!row.evidence || !['installed', 'returned', 'reused'].includes(row.state)))
    ctx.addIssue({ code: 'custom', message: 'Only evidenced counts enter measured totals' });
});

export function reconcileCustody(input: unknown, expectedIds: readonly string[]) {
  const expected = new Set(expectedIds.map(id => fieldId.parse(id)));
  if (expected.size !== expectedIds.length) throw new Error('Duplicate inventory identifier');
  const rows = z.array(receipt).max(10000).parse(input);
  const receipts = new Set<string>();
  const byComponent = new Map<string, z.infer<typeof receipt>>();
  for (const row of rows.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
    if (!expected.has(row.componentId) || receipts.has(row.id)) throw new Error('Unknown component or duplicate receipt');
    receipts.add(row.id);
    const previous = byComponent.get(row.componentId);
    if (previous && Date.parse(previous.at) === Date.parse(row.at)) throw new Error('Ambiguous custody order');
    byComponent.set(row.componentId, row);
  }
  const latest = expectedIds.map(id => ({ id, receipt: byComponent.get(id) ?? null }));
  const measured = latest.reduce((sum, item) => sum + (item.receipt?.measuredQuantity ?? 0), 0);
  if (!Number.isSafeInteger(measured)) throw new Error('Measured custody total is out of range');
  return { latest, measured, unknownQuantity: latest.filter(({ receipt }) => receipt?.measuredQuantity == null).map(({ id }) => id) };
}
