// The static check behind "INTEL_KEYS is read-only" (SCENO-INT-19, #599),
// as a function so the test can run it on the real sources and on known
// bypasses. It is lexical: it limits how `env` and `Env` may appear at all,
// so a binding cannot be reached by a computed name, an alias, a spread or a
// copy without failing here. The structural layer is the KeysBinding type
// (tsc refuses any direct use of the raw binding); readOnlyD1 and review are
// the others.
//
// Name-based by nature, it does not see the bindings reached under another
// name (a renamed fetch parameter, `arguments`, the cloudflare:workers env),
// or a local function shadowing readOnlyD1 or the three listed callers.

import ts from 'typescript';

/**
 * Source without comments, from the TypeScript printer, so string, template
 * and regular expression literals are parsed as such: `'a//'` or `'/*'` in a
 * string cannot hide the rest of the line. String literals are kept, so
 * env['INTEL_KEYS'] still counts.
 */
export function withoutComments(text: string): string {
  const file = ts.createSourceFile('check.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  return ts.createPrinter({ removeComments: true }).printFile(file);
}

/** The only forms in which `env` may appear: a typed parameter, a static member read, or one of the listed calls. */
const ENV_FORMS = [
  /^env: Env\b/,
  /^env\.(?!INTEL_KEYS\b)[A-Z][A-Z_]*\b(?!\s*\()/,
  /^env\.INTEL_KEYS\)/, // only inside readOnlyD1(, checked below
  /^env\)/, // registryFor(env), depsFor(env), runDaily(controller, env), runQueue(batch, env)
  /^env,/, // alertOwner(env, …)
];
const ENV_CALLERS = /(?:^|[^\w$.])(?:(?:registryFor|depsFor|alertOwner)\(|runDaily\(controller, |runQueue\(batch, )$/;

/**
 * Syntax the name scan cannot see through: an identifier spelled with a
 * Unicode escape (`INTEL\u005fKEYS` is the identifier INTEL_KEYS), and the
 * `any` type, which erases the KeysBinding brand.
 */
function syntaxFindings(name: string, text: string): string[] {
  const file = ts.createSourceFile('check.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) && node.getText(file) !== ts.idText(node as ts.Identifier)) {
      out.push(`${name}: identifier written with an escape: ${ts.idText(node as ts.Identifier)}`);
    }
    if (node.kind === ts.SyntaxKind.AnyKeyword) out.push(`${name}: the any type erases the KeysBinding brand`);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return out;
}

/** Findings for one file under src/ (its path relative to src/): an empty list means it passes. */
export function bindingFindings(name: string, text: string): string[] {
  // Only .ts sources may sit under src/: anything else could be bundled without being scanned.
  if (!name.endsWith('.ts') || /\.(?:m|c)ts$/.test(name)) return [`${name}: not a .ts source, so not scanned`];
  const src = withoutComments(text);
  const findings: string[] = syntaxFindings(name, text);
  for (const m of src.matchAll(/\benv\b/g)) {
    const at = m.index!;
    const after = src.slice(at);
    const before = src.slice(Math.max(0, at - 40), at);
    const end = src.indexOf('\n', at);
    const line = src.slice(src.lastIndexOf('\n', at) + 1, end === -1 ? undefined : end).trim();
    const form = ENV_FORMS.findIndex((re) => re.test(after));
    if (form === -1 || /[.?]\s*$/.test(before)) findings.push(`${name}: env used as \`${line}\``);
    else if (form === 2 && !/(?:^|[^\w$.])readOnlyD1\($/.test(before)) findings.push(`${name}: env.INTEL_KEYS outside readOnlyD1: \`${line}\``);
    else if ((form === 3 || form === 4) && !ENV_CALLERS.test(before)) findings.push(`${name}: env passed to an unlisted function: \`${line}\``);
  }
  // Env may only type an `env` parameter (or be declared), so no other name holds the bindings.
  for (const m of src.matchAll(/\bEnv\b/g)) {
    const before = src.slice(Math.max(0, m.index! - 20), m.index!);
    if (!/\benv: $/.test(before) && !/export interface $/.test(before)) findings.push(`${name}: Env used outside an env parameter`);
  }
  // The name itself, strings included, appears only in the allowed places.
  const allowed = name === 'index.ts' ? ['INTEL_KEYS: KeysBinding;', 'readOnlyD1(env.INTEL_KEYS)'] : name === 'stores.ts' ? ["'INTEL_KEYS is read-only: one SELECT statement only'"] : [];
  let rest = src;
  for (const ok of allowed) {
    if (rest.split(ok).length - 1 !== 1) findings.push(`${name}: expected exactly one ${ok}`);
    rest = rest.replace(ok, '');
  }
  if (/INTEL_KEYS|KEYS['"`]|['"`]INTEL_/.test(rest)) findings.push(`${name}: names INTEL_KEYS (or part of it) outside readOnlyD1`);
  if (rest.includes('INTEL_OBJECTS')) findings.push(`${name}: uses INTEL_OBJECTS`);
  findings.push(...queueFindings(name, src));
  return findings;
}

/**
 * The queue rules of #601 (resource plan deadLetterQueues[0].metricsBinding:
 * metrics-only, sendCalls forbidden). INTEL_DLQ_METRICS and INTEL_QUEUE are
 * named only in index.ts, each in exactly the listed forms, so the
 * dead-letter binding reaches nothing but readDlqMetrics (which calls
 * metrics() and nothing else). And send or sendBatch, under any spelling a
 * name scan sees, appears only in its listed places: the producer call in
 * dispatchOutbox, the owner alert, and their two type declarations. A send
 * on the dead-letter binding would need one more.
 */
const QUEUE_NAMES: Record<string, Record<string, number>> = {
  'index.ts': {
    'INTEL_QUEUE: QueueProducer;': 1,
    'dispatchOutbox(env.INTEL_DB, env.INTEL_QUEUE, {': 2,
    'INTEL_DLQ_METRICS: DlqMetricsBinding;': 1,
    'readDlqMetrics(env.INTEL_DLQ_METRICS)': 1,
  },
};
const SEND_FORMS: Record<string, Record<string, number>> = {
  'index.ts': { 'send(message: unknown): Promise<void>;': 1, 'env.INTEL_OWNER_ALERT.send(new EmailMessage(': 1 },
  'queue.ts': { 'sendBatch(messages: {': 1, 'await producer.sendBatch(bodies.map(': 1 },
};

function queueFindings(name: string, src: string): string[] {
  const out: string[] = [];
  let rest = src;
  for (const [form, n] of Object.entries(QUEUE_NAMES[name] ?? {})) {
    if (rest.split(form).length - 1 !== n) out.push(`${name}: expected ${n} of ${form}`);
    rest = rest.split(form).join('');
  }
  for (const binding of ['INTEL_QUEUE', 'INTEL_DLQ_METRICS', 'DLQ_METRICS']) if (rest.includes(binding)) out.push(`${name}: names ${binding} outside its listed forms`);
  let sends = src;
  for (const [form, n] of Object.entries(SEND_FORMS[name] ?? {})) {
    if (sends.split(form).length - 1 !== n) out.push(`${name}: expected ${n} of ${form}`);
    sends = sends.split(form).join('');
  }
  // Any other send or sendBatch, or a string naming one. A name built at run time ('se' + 'nd') is not seen
  // here; it cannot reach the dead-letter binding, which only readDlqMetrics receives (below).
  if (/send/i.test(sends)) out.push(`${name}: send or sendBatch outside its listed places`);
  // The dead-letter binding's type is named only where listed, so it is not cast to another type, and
  // readDlqMetrics, the one function that receives it, does nothing but call metrics().
  const metricsType = ({ 'queue.ts': 2, 'index.ts': 2 } as Record<string, number>)[name] ?? 0;
  if ((src.match(/\bDlqMetricsBinding\b/g) ?? []).length !== metricsType) out.push(`${name}: DlqMetricsBinding named outside its listed places`);
  const reader = /export async function readDlqMetrics\(binding: DlqMetricsBinding\): Promise<DlqMetrics> \{\s*return binding\.metrics\(\);\s*\}/g;
  if ((src.match(reader) ?? []).length !== (name === 'queue.ts' ? 1 : 0)) out.push(`${name}: readDlqMetrics must only return binding.metrics()`);
  if ((src.match(/\breadDlqMetrics\b/g) ?? []).length !== (({ 'queue.ts': 1, 'index.ts': 2 } as Record<string, number>)[name] ?? 0)) out.push(`${name}: readDlqMetrics used outside its listed places`);
  // Owner approval of a replay is written by the owner in the D1 console, never by the Worker.
  // Only sent_at is set, once, by dispatchOutbox (the migration's triggers refuse the rest too).
  const approvalWrites = [/\bINTO\s+dlq_replays\b/i, /\bUPDATE\s+dlq_replays\s+SET\s+(?!sent_at = \?4 WHERE)/i, /\bDELETE\s+FROM\s+dlq_replays\b/i];
  if (approvalWrites.some((re) => re.test(src))) out.push(`${name}: writes an owner approval (dlq_replays)`);
  return out;
}
