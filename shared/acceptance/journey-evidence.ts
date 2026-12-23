import { z } from 'zod';
import { digest, fieldId, hashRecord, instant, takePin } from '../venue/operations';

const sha = z.string().regex(/^[0-9a-f]{40}$/);
const scope = z.enum(['local', 'deployed', 'physical', 'participant', 'receiver']);
const context = z.object({
  frontend: sha, api: sha, input: digest, configuration: digest, runtime: fieldId,
  browser: fieldId.nullable(), receiver: fieldId.nullable(),
}).strict();
const requirement = z.object({
  id: fieldId, scope, context, oracle: digest, writer: fieldId, reviewer: fieldId,
  shards: z.array(fieldId).min(1).max(64), releasedAt: instant,
}).strict().refine(row => row.writer !== row.reviewer && new Set(row.shards).size === row.shards.length);
const attempt = z.object({
  claim: fieldId, shard: fieldId, attempt: z.number().int().positive().max(100), scope, context, oracle: digest,
  writer: fieldId, reviewer: fieldId, observedAt: instant, expiresAt: instant, artifact: digest,
  result: z.enum(['pass', 'fail', 'skipped', 'outage']),
}).strict();
const register = z.object({ version: z.literal(1), attempts: z.array(attempt).max(10_000) }).strict();

/** Artifacts are admitted by the existing trusted transport before they enter this register. */
export async function evaluateJourneyEvidence(requirements: unknown, input: unknown, admittedArtifacts: ReadonlySet<string>, now: Date) {
  const claims = z.array(requirement).min(1).max(100).parse(requirements);
  if (new Set(claims.map(row => row.id)).size !== claims.length) throw new Error('Duplicate claim');
  const { attempts } = register.parse(input);
  const owned = new Map(claims.map(row => [row.id, row]));
  for (const row of attempts)
    if (!owned.get(row.claim)?.shards.includes(row.shard)) throw new Error('Attempt refers to an unknown claim or shard');

  return Promise.all(claims.map(async claim => {
    const contextDigest = await hashRecord(claim.context);
    const shards = await Promise.all(claim.shards.map(async shard => {
      const rows = attempts.filter(row => row.claim === claim.id && row.shard === shard).sort((a, b) => a.attempt - b.attempt);
      const firstFailure = rows.find(row => row.result !== 'pass') ?? null;
      let hold: string | null = rows.length ? null : 'missing shard';
      for (let index = 0; index < rows.length; index++) {
        const row = rows[index];
        if (row.attempt !== index + 1) { hold = 'missing or duplicate attempt'; break; }
        if (row.scope !== claim.scope || row.writer !== claim.writer || row.reviewer !== claim.reviewer
          || row.oracle !== claim.oracle || await hashRecord(row.context) !== contextDigest) { hold = 'scope or build differs'; break; }
        const observed = Date.parse(row.observedAt), expiry = Date.parse(row.expiresAt);
        if (!Number.isFinite(now.valueOf()) || observed < Date.parse(claim.releasedAt) || observed > now.valueOf() || expiry <= observed
          || (index > 0 && observed < Date.parse(rows[index - 1].observedAt))) { hold = 'observation timing differs'; break; }
        if (!admittedArtifacts.has(row.artifact)) { hold = 'missing admitted artifact'; break; }
      }
      const latest = rows.at(-1);
      if (!hold && latest) {
        if (Date.parse(latest.expiresAt) <= now.valueOf()) hold = 'latest evidence expired';
        else if (latest.result !== 'pass') hold = latest.result;
      }
      return { shard, hold, firstFailure, latest: latest ?? null };
    }));
    return { claim: claim.id, status: shards.some(row => row.hold) ? 'hold' as const : 'pass' as const, shards };
  }));
}

const completion = z.object({
  take: takePin, input: digest, kind: z.enum(['geometry', 'caption', 'emitter', 'render', 'package']),
  sha256: digest,
}).strict();
type Completion = z.infer<typeof completion>;

type CompletionInputs = Partial<Record<Completion['kind'], string>>;
type Attached = Partial<Record<Completion['kind'], Completion>>;

function belongsTo(row: Completion, take: Completion['take'], inputs: CompletionInputs) {
  return row.take.projectId === take.projectId && row.take.takeId === take.takeId && row.take.revision === take.revision
    && row.take.sha256 === take.sha256 && Object.hasOwn(inputs, row.kind) && inputs[row.kind] === row.input;
}

/** Drop superseded readbacks as soon as the target changes, before any new job returns. */
export function retainJourneyCompletions(take: Completion['take'], inputs: CompletionInputs, current: Attached): Attached {
  return Object.fromEntries(Object.entries(current).filter(([kind, row]) => row.kind === kind && belongsTo(row, take, inputs)));
}

/** A job completed in any order can only attach to its target's current input. */
export function attachJourneyCompletion(take: Completion['take'], inputs: CompletionInputs, current: Attached, candidate: unknown): Attached {
  const row = completion.parse(candidate);
  const currentMatches = retainJourneyCompletions(take, inputs, current);
  if (!belongsTo(row, take, inputs)) return currentMatches;
  const accepted = currentMatches[row.kind];
  if (accepted) {
    if (accepted.sha256 !== row.sha256) throw new Error('Same target and input produced conflicting outputs');
    return currentMatches;
  }
  return { ...currentMatches, [row.kind]: row };
}

const blindCase = z.object({ id: fieldId, input: digest, family: fieldId }).strict();
const blindKey = z.object({
  version: z.literal(1), reviewer: fieldId, cases: z.array(blindCase.extend({ expected: z.enum(['detect', 'accept']) })).length(24),
}).strict();
const submission = z.object({ id: fieldId, input: digest, result: z.enum(['detect', 'accept']) }).strict();

/** Used after submissions are frozen. The runner receives the inputs and case IDs separately.
 * The reviewer supplies the key and its out-of-band commitment. */
export async function gradeBlindJourney(writer: string, input: unknown, keyInput: unknown, keySha256: string) {
  const key = blindKey.parse(keyInput);
  if (writer === key.reviewer || await hashRecord(key) !== keySha256) throw new Error('Independent answer key is missing or changed');
  const submitted = z.array(submission).length(24).parse(input);
  const byId = new Map(submitted.map(row => [row.id, row]));
  const uniqueness = new Set(key.cases.map(row => row.id));
  const inputs = new Set(key.cases.map(row => row.input));
  const families = new Map<string, Set<string>>();
  for (const row of key.cases) {
    const family = families.get(row.family) ?? new Set<string>();
    family.add(row.expected);
    families.set(row.family, family);
  }
  if (byId.size !== 24 || uniqueness.size !== 24 || inputs.size !== 24 || families.size !== 12
    || Array.from(families.values()).some(pair => pair.size !== 2)) throw new Error('Answer key needs 12 independent fault/equivalent pairs');
  return key.cases.map(row => {
    const received = byId.get(row.id);
    return { id: row.id, pass: received?.input === row.input && received.result === row.expected };
  });
}
