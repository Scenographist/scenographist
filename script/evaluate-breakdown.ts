/** Offline only: never calls a provider, accepts terms or reports provider latency. */
import { readFile } from 'node:fs/promises';
import { evaluateBreakdownRecording, type BreakdownRecording, type ExpectedBreakdownElement } from '../shared/breakdown-evaluation';

const [caseText, labelText] = await Promise.all([
  readFile(new URL('../evals/breakdown/cases.json', import.meta.url), 'utf8'),
  readFile(new URL('../evals/breakdown/labels.json', import.meta.url), 'utf8'),
]);
const cases: BreakdownRecording[] = JSON.parse(caseText);
const labels: Record<string, ExpectedBreakdownElement[]> = JSON.parse(labelText);
const results = cases.map(fixture => {
  const start = performance.now();
  const result = evaluateBreakdownRecording(fixture, labels[fixture.id]);
  return { ...result, localValidationMs: Number((performance.now() - start).toFixed(3)), providerLatencyMs: null };
});
const count = (key: 'structuredValid' | 'acceptedByValidator' | 'geometryValid' | 'dimensionallyConsistent' | 'materialsMatchLabels') => results.filter(result => result[key] === true).length;
console.log(JSON.stringify({ mode: 'offline authored recordings with independent brief labels', liveProviderCalls: 0,
  providerFailureRate: null, summary: { cases: results.length, structurallyValid: count('structuredValid'),
    acceptedByValidator: count('acceptedByValidator'), validGeometry: count('geometryValid'),
    dimensionallyConsistent: count('dimensionallyConsistent'), casesWithExplicitMaterials: results.filter(result => result.materialsMatchLabels !== null).length, explicitMaterialCasesMatch: count('materialsMatchLabels') }, results }, null, 2));
if (!results.length || results.some(result => result.error || !result.acceptedByValidator || !result.dimensionallyConsistent || result.materialsMatchLabels === false)) process.exitCode = 1;
