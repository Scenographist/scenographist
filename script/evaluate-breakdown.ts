/** Offline only: never calls a provider, accepts terms or reports provider latency. */
import { readFile } from 'node:fs/promises';
import { compatibilityMismatches, evaluateBreakdownRecording, type BreakdownRecording, type CompatibilityRecording, type ExpectedBreakdownElement } from '../shared/breakdown-evaluation';

const [caseText, labelText, compatibilityText] = await Promise.all([
  readFile(new URL('../evals/breakdown/cases.json', import.meta.url), 'utf8'),
  readFile(new URL('../evals/breakdown/labels.json', import.meta.url), 'utf8'),
  readFile(new URL('../evals/breakdown/compatibility.json', import.meta.url), 'utf8'),
]);
const cases: BreakdownRecording[] = JSON.parse(caseText);
const labels: Record<string, ExpectedBreakdownElement[]> = JSON.parse(labelText);
const results = cases.map(fixture => {
  const start = performance.now();
  const result = evaluateBreakdownRecording(fixture, labels[fixture.id]);
  return { ...result, localValidationMs: Number((performance.now() - start).toFixed(3)), providerLatencyMs: null };
});
// Compatibility recordings carry their own authored labels and the expected
// verdict: accepted, refused, unstructured, invalid input or detected only by labels.
const compatibilityCases: CompatibilityRecording[] = JSON.parse(compatibilityText);
const compatibility = compatibilityCases.map(fixture => {
  const result = evaluateBreakdownRecording(fixture, fixture.labels);
  return { group: fixture.group, ...result, mismatches: compatibilityMismatches(result, fixture.expected) };
});
const count = (key: 'structuredValid' | 'acceptedByValidator' | 'geometryValid' | 'dimensionallyConsistent' | 'materialsMatchLabels') => results.filter(result => result[key] === true).length;
console.log(JSON.stringify({ mode: 'offline authored recordings with independent brief labels', liveProviderCalls: 0,
  providerFailureRate: null, summary: { cases: results.length, structurallyValid: count('structuredValid'),
    acceptedByValidator: count('acceptedByValidator'), validGeometry: count('geometryValid'),
    dimensionallyConsistent: count('dimensionallyConsistent'), casesWithExplicitMaterials: results.filter(result => result.materialsMatchLabels !== null).length, explicitMaterialCasesMatch: count('materialsMatchLabels') }, results,
  compatibility: { cases: compatibility.length, matchingExpectation: compatibility.filter(result => !result.mismatches.length).length,
    byGroup: Object.fromEntries([...new Set(compatibility.map(result => result.group))].map(group => [group, compatibility.filter(result => result.group === group).length])),
    results: compatibility } }, null, 2));
if (!compatibility.length || compatibility.some(result => result.mismatches.length)) process.exitCode = 1;
if (!results.length || results.some(result => result.error || !result.acceptedByValidator || !result.dimensionallyConsistent || result.materialsMatchLabels === false)) process.exitCode = 1;
