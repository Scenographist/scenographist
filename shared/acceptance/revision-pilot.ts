import { z } from 'zod';
import { digest, fieldId, instant } from '../venue/operations';
const seconds = z.number().int().min(0).max(60 * 60 * 24 * 14);
const measures = z.object({
  activeSeconds: seconds, waitingSeconds: seconds, reviewSeconds: seconds, repairSeconds: seconds, supportSeconds: seconds,
  corrections: z.number().int().nonnegative(), misunderstoodSuggestions: z.number().int().nonnegative(),
  inaccessibleSteps: z.number().int().nonnegative(),
}).strict();
const task = z.object({
  state: z.enum(['not_started', 'unfinished', 'withdrawn', 'complete']),
  effort: measures.nullable(), grade: z.object({
    reviewer: fieldId, a: digest, b: digest, receiver: fieldId, accepted: z.boolean(), hardViolations: z.number().int().nonnegative(),
  }).strict().nullable(),
  costMinor: z.number().int().nonnegative().max(1_000_000_000).nullable(),
}).strict().superRefine((row, ctx) => {
  if (row.state === 'complete' && (!row.effort || !row.grade || row.grade.a === row.grade.b))
    ctx.addIssue({ code: 'custom', message: 'Complete task needs distinct exact A and B, effort and receiver grade' });
  if (row.state !== 'complete' && row.grade)
    ctx.addIssue({ code: 'custom', message: 'Incomplete tasks cannot have a final grade' });
});
const ledger = z.object({
  version: z.literal(1), kind: z.enum(['synthetic', 'participant']), currency: z.string().regex(/^[A-Z]{3}$/),
  assignments: z.array(z.object({
    studio: fieldId, author: fieldId, assignment: fieldId, industry: z.enum(['game', 'film', 'stage', 'architecture']),
    order: z.enum(['usual-first', 'scenographist-first']), assignedAt: instant,
    /** The matched brief done in the usual tools; the other one is done in Scenographist. */
    usualBrief: z.enum(['X', 'Y']).optional(),
    usual: task, scenographist: task, purchase: z.enum(['none', 'pending', 'settled', 'refunded']),
    firstProject: fieldId.nullable(),
    secondProject: z.object({ id: fieldId, createdAt: instant }).strict().nullable(),
  }).strict()).max(12),
}).strict();

const accepted = (row: z.infer<typeof task>) => row.grade?.accepted === true && row.grade.hardViolations === 0;
const median = (sorted: number[]) => {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length ? (sorted[mid] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2 : null;
};
const windowMs = 60 * 24 * 60 * 60 * 1000;

/** Counts include unfinished and withdrawn assignments. Synthetic data yields a rehearsal only. */
export function summarizeRevisionPilot(input: unknown, asOf: Date) {
  const data = ledger.parse(input);
  const rows = data.assignments;
  for (const key of ['studio', 'assignment'] as const)
    if (new Set(rows.map(row => row[key])).size !== rows.length) throw new Error('Duplicate studio or assignment');
  const now = asOf.valueOf();
  if (!Number.isFinite(now)) throw new Error('Invalid study observation time');
  for (const row of rows) {
    if ([row.usual.grade, row.scenographist.grade].some(grade => grade?.reviewer === row.author)) throw new Error('Independent receiver grader required');
    const assigned = Date.parse(row.assignedAt);
    const second = row.secondProject && Date.parse(row.secondProject.createdAt);
    if (assigned > now || (second !== null && (second < assigned || second > now || !row.firstProject || row.firstProject === row.secondProject?.id)))
      throw new Error('Invalid follow-up observation');
  }
  // Someone who withdrew their data must not count towards the decision.
  if (data.kind === 'participant' && rows.some(row => row.usual.state === 'withdrawn' && row.scenographist.state === 'withdrawn'
    && (row.purchase !== 'none' || row.firstProject || row.secondProject))) throw new Error('A withdrawn studio cannot keep a purchase or project');
  const projectIds = rows.flatMap(row => [row.firstProject, row.secondProject?.id].filter((id): id is string => Boolean(id)));
  if (new Set(projectIds).size !== projectIds.length) throw new Error('Duplicate project cannot count toward follow-up');
  const compared = rows.filter(row => accepted(row.usual) && accepted(row.scenographist));
  const savings = compared.flatMap(row => row.usual.effort!.activeSeconds > 0
    ? [1 - row.scenographist.effort!.activeSeconds / row.usual.effort!.activeSeconds] : []).sort((a, b) => a - b);
  const saved = median(savings);
  const acceptedViolation = rows.some(row => [row.usual, row.scenographist].some(t => t.grade?.accepted && t.grade.hardViolations > 0));
  const purchased = rows.filter(row => row.purchase === 'settled');
  const repeated = rows.filter(row => row.secondProject && Date.parse(row.secondProject.createdAt) - Date.parse(row.assignedAt) <= windowMs);
  const openWindows = rows.filter(row => !repeated.includes(row) && now - Date.parse(row.assignedAt) < windowMs);
  // Three studios per industry, and three for each order and brief together.
  const threeEach = (keys: string[], groups: number) => keys.length === 12 && new Set(keys).size === groups
    && Array.from(new Set(keys)).every(key => keys.filter(other => other === key).length === 3);
  const completeAllocation = rows.every(row => row.usualBrief) && threeEach(rows.map(row => row.industry), 4)
    && threeEach(rows.map(row => `${row.order} ${row.usualBrief}`), 4);
  return {
    kind: data.kind, currency: data.currency, assigned: rows.length,
    completePairs: rows.filter(row => row.usual.state === 'complete' && row.scenographist.state === 'complete').length,
    acceptedPairs: compared.length, timedPairs: savings.length, medianPairedActiveSaving: saved,
    acceptedViolation, settledUnrefunded: purchased.length, secondProjects: repeated.length,
    overlap: repeated.filter(row => purchased.includes(row)).length, incompleteWindows: openWindows.length,
    byIndustry: ['game', 'film', 'stage', 'architecture'].map(industry => {
      const cohort = rows.filter(row => row.industry === industry);
      const cost = (workflow: 'usual' | 'scenographist', onlyAccepted: boolean) => {
        const measured = cohort.map(row => row[workflow]).filter(task => task.state !== 'not_started' && (!onlyAccepted || accepted(task)));
        const observed = measured.filter(task => task.costMinor !== null);
        return { cases: measured.length, costsKnown: observed.length, costMinor: observed.length ? observed.reduce((sum, task) => sum + task.costMinor!, 0) : null };
      };
      return { industry, usual: { started: cost('usual', false), accepted: cost('usual', true) },
        scenographist: { started: cost('scenographist', false), accepted: cost('scenographist', true) } };
    }),
    disposition: data.kind === 'synthetic' || !completeAllocation || acceptedViolation ? 'hold'
      : compared.length >= 8 && savings.length >= 8 && saved !== null && saved >= .25 && purchased.length >= 4 && repeated.length >= 3 ? 'continue'
      : openWindows.length ? 'hold' : 'revise',
  };
}
