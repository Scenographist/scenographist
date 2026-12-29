// Who outside Scenographist can receive data, and which secrets exist? (#1335, #1321)
//
// policy/outside-parties.json is written by hand. This compares it with the code: every
// host spelled out in worker, shared and client code or a public page, every binding in the
// Wrangler files, every provider in the register, and every text setting the Workers read.
// Writes docs/outside-parties.md. scripts/ci/outside-parties.test.mjs fails when
// something is missing, no longer used, or the page is stale.
//
// Not seen: a host that only exists in a setting or arrives in data. The
// address of the GPU host and the download addresses that a provider returns are such.
//
//   node scripts/inventory/outside-parties.mjs          write the page
//   node scripts/inventory/outside-parties.mjs --check  exit 1 when it is stale
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const SOURCE = 'policy/outside-parties.json';
export const OUTPUT = 'docs/outside-parties.md';
const CODE = /^(?:worker|shared|client\/src)\/.*\.(?:tsx?|jsx?|mjs)$|^client\/(?:index\.html|public\/.*\.(?:html|js))$/;
const TEST = /\.(?:test|spec)\.|(?:^|\/)(?:test|tests|__tests__|__mocks__)\//;
/** Our own addresses, reserved example names, and names that identify a format. */
const OURS = /(?:^|\.)(?:scenographist\.com|example(?:\.(?:com|org|net|test))?|w3\.org|localhost)$/;

export function hosts(files) {
  const found = new Map();
  for (const { path, source } of files) {
    if (!CODE.test(path) || TEST.test(path)) continue;
    for (const [, host] of source.matchAll(/(?:https?|wss?):\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi)) {
      const name = host.toLowerCase();
      if (!OURS.test(name)) found.set(name, [...(found.get(name) ?? []), path]);
    }
  }
  return found;
}
/** Resources named in a Wrangler file, except rate limiters and version data, which store no content. */
export const bindings = (toml) => [...new Set([...toml.matchAll(/^\s*\[\[?(?:env\.\w+\.)?([\w.]+)\]\]?([^[]*)/gm)]
  .filter(([, table]) => !/^(?:unsafe|version_metadata|migrations|vars)/.test(table))
  .flatMap(([, , body]) => [...body.matchAll(/^\s*(?:binding|name)\s*=\s*"([A-Z][A-Z0-9_]*)"/gm)].map(m => m[1])))].sort();
export const providers = (source) => [...source.slice(source.indexOf('export const providers = {'), source.indexOf('} as const')).matchAll(/^ {2}"?([a-z0-9-]+)"?: \{/gm)].map(m => m[1]);
/** Text settings of an Env interface. A secret arrives the same way as any other text. */
export const settings = (source) => [...source.matchAll(/^ {2}([A-Z][A-Z0-9_]*)\??: string;/gm)].map(m => m[1]);

/** What the record lacks, or lists although the code no longer has it. */
export function problems(record, { files, toml, providerSource, envSources }) {
  const out = [], listed = (key) => record.parties.flatMap(p => p[key]);
  const compare = (what, inCode, inRecord) => {
    for (const x of inCode) if (!inRecord.includes(x)) out.push(`${what} ${x} is not in ${SOURCE}`);
    for (const x of inRecord) if (!inCode.includes(x)) out.push(`${what} ${x} is listed but the code no longer has it`);
    for (const x of new Set(inRecord)) if (inRecord.filter(y => y === x).length > 1) out.push(`${what} ${x} is listed twice`);
  };
  compare('host', [...hosts(files).keys()], [...listed('hosts'), ...Object.keys(record.notContacted)]);
  // The mail sender is optional and in no Wrangler file until the owner chooses one.
  compare('binding', [...new Set([...bindings(toml), 'AUTH_EMAIL'])], listed('bindings'));
  compare('provider', providers(providerSource), listed('providers'));
  compare('setting', [...new Set(envSources.flatMap(settings))], [...record.secrets.map(s => s.name), ...record.settings]);
  return out;
}

const cell = (v) => v === null ? '**not decided**' : String(v).replaceAll('|', '\\|');
export function render(record) {
  return `# Outside companies and secrets

Written by \`scripts/inventory/outside-parties.mjs\` from \`${SOURCE}\`. Edit that file, then run the script.
It is an engineering inventory for the owner and a lawyer. It is not the published list of
#1335 and not legal text. CI fails when the code contacts a host, uses a Cloudflare resource, registers a
provider or reads a setting that is not listed. It cannot see an address that exists only in
a setting or comes back from a provider, a setting whose type is not plain text, or a
service binding such as \`FILE_SCANNER\`.

## Who can receive data

| Company | For | What it gets | When | Where | Agreement | Approved |
| --- | --- | --- | --- | --- | --- | --- |
${record.parties.map(p => `| ${[p.name, p.purpose, p.data, p.sentWhen, p.location, p.agreement, p.approved].map(cell).join(' | ')} |`).join('\n')}

People can also connect their own tools through [Connect](connect.md). Those read what the
person allows, and the person chooses them, so they are not in this table.

## Secrets

Names only. **No value belongs in this file or anywhere in the repository.** Still needed from the owner for
each: where the master copy is kept, who holds it, when it was last changed and how often it should be.

| Secret | For | To change it | If it leaked |
| --- | --- | --- | --- |
${record.secrets.map(s => `| \`${s.name}\` | ${[s.purpose, s.rotate, s.ifLeaked].map(cell).join(' | ')} |`).join('\n')}

Cloudflare account tokens and the GitHub token of CI are not read by the app. They need the same record in the
owner's own register (#1316).
`;
}

export function readAll(root) {
  const read = (p) => readFileSync(new URL(p, root), 'utf8');
  const paths = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', 'worker', 'shared', 'client'], { cwd: fileURLToPath(root), encoding: 'utf8' }).split('\n').filter(p => CODE.test(p) && !TEST.test(p));
  return {
    files: paths.map(path => ({ path, source: read(path) })),
    toml: read('wrangler.toml'),
    providerSource: read('worker/services/providers.ts'),
    envSources: [read('worker/env.ts'), read('worker/maintenance/index.ts')],
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = new URL('../../', import.meta.url), record = JSON.parse(readFileSync(new URL(SOURCE, root), 'utf8'));
  const wrong = problems(record, readAll(root)), text = render(record);
  for (const w of wrong) console.error(w);
  if (process.argv.includes('--check')) {
    if (readFileSync(new URL(OUTPUT, root), 'utf8') !== text) { console.error(`${OUTPUT} is stale`); process.exitCode = 1; }
  } else { writeFileSync(new URL(OUTPUT, root), text); console.log(`wrote ${OUTPUT}`); }
  if (wrong.length) process.exitCode = 1;
}
