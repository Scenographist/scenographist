import { pathToFileURL } from 'node:url';
import { checks, flows, requirements } from './requirements.mjs';

// Public CI summary for the design acceptance contract. Built only from the
// authored public contract (counts and IDs) and the test step outcome; it never
// reads a private inventory, link or artwork.
export function designSummary(outcome) {
  const rows = requirements();
  const deviceRows = rows.filter(row => row.checks.includes('device')).length;
  const byIssue = issue => rows.filter(row => row.issue === issue).length;
  const passed = outcome === 'success';
  return [
    '## Design acceptance contract',
    '',
    `**Result: ${passed ? 'passed' : ['failure', 'cancelled', 'skipped'].includes(outcome) ? outcome : 'not reported'}**`,
    '',
    '| Contract | Count |',
    '| --- | --- |',
    `| Required rows (#149 / #158) | ${rows.length} (${byIssue(149)} / ${byIssue(158)}) |`,
    `| Flows | ${flows.length} |`,
    `| Check IDs | ${Object.keys(checks).length} |`,
    `| Rows that also need physical-device evidence | ${deviceRows} |`,
    '',
    '**What this run proved**',
    '',
    '- The authored public contract is self-consistent: every row has a unique key and every check ID it lists exists.',
    '- The validator rejects synthetic inventories with a missing, duplicated or unknown board, a reused native ID, a wrong or unobserved native frame, a non-private link, a missing check mapping or a missing device status, and its diagnostics never echo the input.',
    '- Inputs are synthetic and authored in the tests. No private inventory, link or artwork was read or uploaded.',
    '',
    '**What it does not prove (needs human or device evidence)**',
    '',
    `- That the ${rows.length} private artboards exist and match: the owner runs \`node scripts/design-acceptance/validate.mjs <private-inventory.json>\` locally; only its pass/fail and problem codes may be shared.`,
    '- Visual fidelity, prototype interactions or implemented behaviour.',
    `- Physical-device behaviour for the ${deviceRows} phone, tablet and landscape rows, recorded separately.`,
    ...(passed ? [] : ['', 'Reproduce locally: `node --test scripts/design-acceptance/*.test.mjs`.']),
    '',
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(designSummary(process.argv[2]));
}
