// How was each page's accessibility checked? (#1337)
//
// policy/pages.json is written by hand. Writes docs/accessibility-by-page.md.
// scripts/ci/page-accessibility.test.mjs fails when a route of the app or a public
// page is missing, a named test is gone or does not scan, or the page is stale.
//
//   node scripts/inventory/page-accessibility.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const SOURCE = 'policy/pages.json';
export const OUTPUT = 'docs/accessibility-by-page.md';
export const SWEEP = 'tests/e2e/page-accessibility.spec.ts';
export const APP = 'client/src/App.tsx';

/** Routes in the app's router, and the ones it matches before the session. */
export function routes(app) {
  const matched = [...app.matchAll(/\/\^\\\/(\w+)\\\/\(\[\^\/\]\+\)/g)].map((m) => `/${m[1]}/:token`);
  return [...new Set([...app.matchAll(/<Route\s+path="([^"]+)"/g)].map((m) => m[1]).concat(matched, app.includes('<KnowledgePage') ? ['/knowledge'] : []))].sort();
}

const WHO = { visitor: 'Anyone', owner: 'Signed in', reviewer: 'Holder of a review link', recipient: 'Holder of a package link', operator: 'Super admin' };
export function render({ pages }) {
  return `# Accessibility by page

Written by \`scripts/inventory/page-accessibility.mjs\` from \`${SOURCE}\`. Edit that file, then run the script.

**Not a conformance claim.** The automated scan (axe) runs in CI at 1440 and 390 px wide on each page as
it opens. It finds only some problems, and does not cover states behind a button unless the named test opens them.
The target, an outside audit and a public statement are owner decisions (#1367).

| Page | Address | Who | Automated scan | Screen-reader pass by a person |
| --- | --- | --- | --- | --- |
${pages.map((p) => `| ${p.name} | \`${p.route}\` | ${WHO[p.who]} | \`${(p.test ?? SWEEP).replace('tests/e2e/', '')}\` | ${p.screenReader ?? '**none recorded**'} |`).join('\n')}

The 3D view cannot be read by a screen reader. Studio offers the object list, the inspector and
the 2D plan instead; [studio-accessibility-validation.md](studio-accessibility-validation.md) records what was checked there.
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = new URL('../../', import.meta.url);
  writeFileSync(new URL(OUTPUT, root), render(JSON.parse(readFileSync(new URL(SOURCE, root), 'utf8'))));
  console.log(`wrote ${OUTPUT}`);
}
