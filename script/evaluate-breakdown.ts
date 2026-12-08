/** Offline only: never calls a provider, accepts terms or reports provider latency. */
import { readFile } from 'node:fs/promises';
import { modelBreakdownSchema, normalizeBreakdownRows, layoutBreakdown } from '../shared/breakdown';
import { validateScene } from '../shared/scene';

const cases = JSON.parse(await readFile(new URL('../evals/breakdown/cases.json', import.meta.url), 'utf8'));
const results = cases.map((fixture: typeof cases[number]) => {
  const start = performance.now();
  const parsed = modelBreakdownSchema.safeParse(fixture.response);
  if (!parsed.success) return { id: fixture.id, structuredValid: false, dimensionallyConsistent: false, error: parsed.error.message };
  const rows = normalizeBreakdownRows(parsed.data.rows, fixture.brief, fixture.fixedDimensions);
  const layout = layoutBreakdown(rows, fixture.fixedDimensions);
  const violations = validateScene({ id: 'evaluation', projectId: 'evaluation', title: fixture.id, discipline: fixture.discipline, revision: 0, settings: {}, bounds: layout.bounds, objects: layout.objects.map(o => ({ ...o, provenance: 'exact' as const })) });
  return { id: fixture.id, structuredValid: true, dimensionallyConsistent: violations.length === 0 && layout.objects.length === fixture.expectedObjectCount, verifiedSources: rows.filter(r => !r.assumed).length, objectCount: layout.objects.length, violations, localValidationMs: Number((performance.now() - start).toFixed(3)), providerLatencyMs: null, limitation: fixture.limitation };
});
console.log(JSON.stringify({ mode: 'offline authored recordings', liveProviderCalls: 0, providerFailureRate: null, results }, null, 2));
if (results.some((r: typeof results[number]) => !r.structuredValid || !r.dimensionallyConsistent)) process.exitCode = 1;
