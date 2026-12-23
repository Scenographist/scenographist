#!/usr/bin/env node
// Sanitized SARIF 2.1.0 of a dependency-findings/v1 document (SCENO-INT-27, #607).
//
// The input is a validated findings document, never a raw npm or GitHub
// report. That document holds no free text from the registry, so neither does
// the SARIF: every message is fixed text around a package name, a version
// range, a severity and a GHSA ID that the closed validator already matched.
//
// An outage is never an empty result list. A not-evaluated document becomes a
// run with executionSuccessful false, a notification with the reason code, and
// no "results" property: in SARIF an empty array says the scan ran and found
// nothing.
//
// This is an export for reading, not a gate: nothing uploads it, and the
// npm-audit and dependency-review jobs (#467) stay the authority.
//
// Usage:
//   node scripts/intelligence/dependency-sarif.mjs <findings.json> <out.sarif>
// Exit: 0 written; 1 written, the findings were not evaluated; 2 nothing written.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { validateFindings } from './dependency-findings.mjs';

/** SARIF level per npm severity. SARIF has three; the npm severity itself is kept in properties. */
export const LEVELS = Object.freeze({ critical: 'error', high: 'error', moderate: 'warning', low: 'note', info: 'note' });
/** Rule of a package that is affected only through a dependency, which has no advisory of its own. */
export const TRANSITIVE_RULE = 'transitive-dependency';
/** Both sources read the lockfile. Neither reports a line, so the location names the file only. */
const LOCKFILE = 'package-lock.json';

const rule = (id) =>
  id === TRANSITIVE_RULE
    ? { id, shortDescription: { text: 'The package depends on a vulnerable package.' } }
    : { id, shortDescription: { text: `Security advisory ${id}` }, helpUri: `https://github.com/advisories/${id}` };

function result(finding, ruleIds) {
  const ruleId = finding.ghsa ?? TRANSITIVE_RULE;
  const name = `${finding.package}${finding.version === null ? '' : ` (${finding.version})`}`;
  return {
    ruleId,
    ruleIndex: ruleIds.indexOf(ruleId),
    // An unknown severity is a warning, never hidden as a note.
    level: LEVELS[finding.severity] ?? 'warning',
    message: { text: finding.ghsa === null ? `${name} depends on a vulnerable package.` : `${name} is affected by ${finding.ghsa}.` },
    locations: [{ physicalLocation: { artifactLocation: { uri: LOCKFILE } } }],
    partialFingerprints: { 'scenoFindingId/v1': finding.id },
    properties: { package: finding.package, version: finding.version, severity: finding.severity, direct: finding.direct, fixAvailable: finding.fixAvailable },
  };
}

/** The SARIF log of a findings document. Throws if the document is not valid. */
export function toSarif(doc) {
  const problems = validateFindings(doc);
  if (problems.length) throw new Error(`not a dependency-findings document: ${problems.join(', ')}`);
  const evaluated = doc.evaluation === 'evaluated';
  const ruleIds = [...new Set(doc.findings.map((f) => f.ghsa ?? TRANSITIVE_RULE))].sort();
  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: { driver: { name: `scenographist-${doc.source}`, rules: ruleIds.map(rule) } },
        automationDetails: { id: `dependency-findings/${doc.source}/` },
        versionControlProvenance: [{ repositoryUri: `https://github.com/${doc.repository}`, revisionId: doc.sha }],
        invocations: [
          evaluated
            ? { executionSuccessful: true }
            : {
                executionSuccessful: false,
                toolExecutionNotifications: [
                  { descriptor: { id: doc.reason }, level: 'error', message: { text: `Dependencies were not evaluated (${doc.reason}). This is not a clean result.` } },
                ],
              },
        ],
        ...(evaluated ? { results: doc.findings.map((f) => result(f, ruleIds)) } : {}),
        properties: { evaluation: doc.evaluation, reason: doc.reason, run: doc.run, findingsDigest: doc.digest },
      },
    ],
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [input, out, ...rest] = process.argv.slice(2);
  if (!input || !out || rest.length) {
    console.error('Usage: dependency-sarif.mjs <findings.json> <out.sarif>');
    process.exitCode = 2;
  } else
    try {
      const doc = JSON.parse(readFileSync(resolve(input), 'utf8'));
      writeFileSync(resolve(out), `${JSON.stringify(toSarif(doc), null, 2)}\n`);
      process.exitCode = doc.evaluation === 'evaluated' ? 0 : 1;
    } catch {
      console.error('dependency-sarif: nothing written (not a valid dependency-findings document, or the output is not writable).');
      process.exitCode = 2;
    }
}
