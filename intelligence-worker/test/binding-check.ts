// The static check behind "INTEL_KEYS is read-only" (SCENO-INT-19, #599),
// as a function so the test can run it on the real sources and on known
// bypasses. It is lexical: it limits how `env` and `Env` may appear at all,
// so a binding cannot be reached by a computed name, an alias, a spread or a
// copy without failing here. The structural layer is the KeysBinding type
// (tsc refuses any direct use of the raw binding); readOnlyD1 and review are
// the others.
//
// The bindings enter src/ only through the pinned default export of index.ts
// (entryFindings), reach only the listed callers, declared only in
// index.ts with its parameter written `env: Env` (callerFindings), and
// index.ts exports nothing workerd could serve as another entrypoint
// (exportFindings). The functions that receive a binding (readOnlyD1,
// readDlqMetrics, dispatchOutbox) are declared only in their home files and
// imported under their own names, so no local function can shadow them.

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
/**
 * The functions `env` may be passed to, and the position of their env parameter. Every declaration
 * of these names is a function in index.ts whose parameter there is written `env: Env`, so the env
 * rules above apply inside it (callerFindings). The calls allowed to pass `env` are derived from
 * this table, so the two cannot drift apart (fourth review of #674, R4-SYNC-1): to pass env to a
 * new function, add it here, and its declaration is then pinned too.
 */
export const ENV_PARAMS: Record<string, number> = { registryFor: 0, depsFor: 0, alertOwner: 0, runDaily: 1, runQueue: 1 };
const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ENV_CALLERS = new RegExp(`(?:^|[^\\w$.])(?:${Object.keys(ENV_PARAMS).map((fn) => `${escapeRe(fn)}\\(${'[A-Za-z_$][\\w$]*, '.repeat(ENV_PARAMS[fn])}`).join('|')})$`);

/**
 * Functions that receive a binding, by their home file: each is declared only there, as a top-level
 * function, and imported only from there under its own name. A local function of the same name
 * (shadowing the real one) or an aliased import fails (fourth review of #674, R4-SHADOW-1).
 */
export const HOMES: Record<string, string> = { readDlqMetrics: 'queue.ts', dispatchOutbox: 'queue.ts', readOnlyD1: 'stores.ts' };

/**
 * Syntax the name scan cannot see through: an identifier spelled with a
 * Unicode escape (`INTEL\u005fKEYS` is the identifier INTEL_KEYS), and the
 * `any` type, which erases the KeysBinding brand.
 */
const REACH_AROUND = new Set(['arguments', 'Reflect', 'globalThis', 'eval', 'Function', 'Proxy', 'structuredClone']);
/** Object's reflection over values: a whole bindings object could be walked through these (#674 review). */
const OBJECT_REFLECTION = new Set(['values', 'entries', 'assign', 'getOwnPropertyDescriptor', 'getOwnPropertyDescriptors', 'fromEntries', 'defineProperty', 'defineProperties', 'getPrototypeOf', 'setPrototypeOf']);
/**
 * Members that reach an object's prototype. The two queue bindings are instances of one runtime
 * class, so code holding INTEL_QUEUE could hook a method the dead-letter binding shares (fifth review
 * of #674, R5-PROTO-1). A backstop only: the structural fix is an owner decision.
 */
const PROTOTYPE_MEMBERS = new Set(['constructor', 'prototype', '__proto__']);
/** verify.ts's plain-object test, the one reviewed use of a prototype in src/. */
const PINNED_PROTOTYPE_USE = { 'verify.ts': 'Object.getPrototypeOf(v) === Object.prototype' } as Record<string, string>;

function syntaxFindings(name: string, text: string): string[] {
  const file = ts.createSourceFile('check.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) && node.getText(file) !== ts.idText(node as ts.Identifier)) {
      out.push(`${name}: identifier written with an escape: ${ts.idText(node as ts.Identifier)}`);
    }
    if (node.kind === ts.SyntaxKind.AnyKeyword) out.push(`${name}: the any type erases the KeysBinding brand`);
    // Ways to reach a binding without naming it where the name scan looks: the handler's own
    // arguments, reflection, the global object, and code built from strings (#601 review).
    if (ts.isIdentifier(node) && REACH_AROUND.has(ts.idText(node))) out.push(`${name}: ${ts.idText(node)} is not allowed in src/`);
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'Object' && OBJECT_REFLECTION.has(node.name.text)) {
      out.push(`${name}: Object.${node.name.text} is not allowed in src/`);
    }
    // Element access by a literal name is caught by the string check below.
    if (ts.isPropertyAccessExpression(node) && PROTOTYPE_MEMBERS.has(node.name.text)) {
      out.push(`${name}: prototype access is not allowed in src/`);
    }
    if (ts.isStringLiteralLike(node) && PROTOTYPE_MEMBERS.has(node.text)) out.push(`${name}: names a prototype member`);
    // `this` only in class members: a plain function called as a method would capture its receiver (R5-PROTO-1).
    if (node.kind === ts.SyntaxKind.ThisKeyword) {
      let fn: ts.Node | undefined = node.parent;
      while (fn && !ts.isFunctionLike(fn) && !ts.isClassLike(fn)) fn = fn.parent;
      while (fn && ts.isArrowFunction(fn)) {
        fn = fn.parent;
        while (fn && !ts.isFunctionLike(fn) && !ts.isClassLike(fn)) fn = fn.parent;
      }
      if (!fn || ts.isFunctionDeclaration(fn) || ts.isFunctionExpression(fn)) out.push(`${name}: this outside a class member`);
    }
    // The Worker's env reaches src/ only through the default export's handlers (pinned in index.ts), never as a module.
    if (ts.isStringLiteralLike(node) && /^cloudflare:workers$/.test(node.text)) out.push(`${name}: cloudflare:workers is not allowed in src/`);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return out;
}

/** Findings for one file under src/ (its path relative to src/): an empty list means it passes. */
export function bindingFindings(name: string, text: string): string[] {
  // Only .ts sources may sit under src/: anything else could be bundled without being scanned.
  if (!name.endsWith('.ts') || /\.(?:m|c)ts$/.test(name)) return [`${name}: not a .ts source, so not scanned`];
  const findings: string[] = [];
  const pinned = PINNED_PROTOTYPE_USE[name];
  if (pinned) text = text.replace(pinned, 'true');
  const src = withoutComments(text);
  findings.push(...syntaxFindings(name, text));
  for (const m of src.matchAll(/\benv\b/g)) {
    const at = m.index!;
    const after = src.slice(at);
    // The whole prefix, not a window: a window could start inside a longer name (fifth review of #674, R5-WIN-1).
    const before = src.slice(0, at);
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
  findings.push(...queueFindings(name, src), ...callerFindings(name, src), ...exportFindings(name, src));
  return findings;
}

/**
 * Pins what the names in ENV_PARAMS and HOMES are bound to. Without this a caller could take the
 * bindings under another name (`runQueue(batch, b: Parameters<typeof runDaily>[1])`, third review
 * of #674, R3-BIND-1), or a local readDlqMetrics could shadow the reviewed one (R4-SHADOW-1).
 */
function callerFindings(name: string, src: string): string[] {
  const file = ts.createSourceFile('check.ts', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    // Declarations that bind the name in scope (a property or method name binds nothing: `x.f(env` is refused by the env rules).
    const parent = node.parent as (ts.Node & { name?: ts.Node }) | undefined;
    // The producer dispatchOutbox holds is never reassigned or shadowed, so its one sendBatch line sends to INTEL_QUEUE (R5-PROTO-1).
    if (ts.isIdentifier(node) && node.text === 'producer' && parent) {
      const assigned = ts.isBinaryExpression(parent) && parent.left === node && parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
      const declared = (parent as { name?: ts.Node }).name === node && !ts.isPropertyAccessExpression(parent) && !ts.isPropertyAssignment(parent) && !ts.isPropertySignature(parent);
      if (assigned || (declared && !(name === 'queue.ts' && ts.isParameter(parent) && ts.isFunctionDeclaration(parent.parent) && parent.parent.name?.text === 'dispatchOutbox'))) out.push(`${name}: producer is reassigned or declared again`);
    }
    const binds = !!parent && (ts.isFunctionDeclaration(parent) || ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isBindingElement(parent) || ts.isClassDeclaration(parent) || ts.isImportSpecifier(parent) || ts.isImportClause(parent) || ts.isNamespaceImport(parent) || ts.isImportEqualsDeclaration(parent) || ts.isEnumDeclaration(parent) || ts.isModuleDeclaration(parent));
    if (ts.isIdentifier(node) && ts.isImportSpecifier(node.parent) && Object.hasOwn(HOMES, node.text)) {
      const spec = node.parent;
      const from = spec.parent.parent.parent.moduleSpecifier;
      const home = HOMES[node.text];
      if (spec.propertyName || !ts.isStringLiteral(from) || from.text !== `./${home}`) out.push(`${name}: ${node.text} may only be imported from ./${home} under its own name`);
    } else if (ts.isIdentifier(node) && Object.hasOwn(HOMES, node.text) && binds && parent!.name === node) {
      if (name !== HOMES[node.text] || parent!.parent !== file) out.push(`${name}: ${node.text} may only be declared at the top level of ${HOMES[node.text]}`);
    } else if (ts.isIdentifier(node) && Object.hasOwn(ENV_PARAMS, node.text) && binds && parent!.name === node) {
      // Only a function has parameters, so any other declaration of the name fails here.
      const pinned = name === 'index.ts' && (parent as ts.SignatureDeclarationBase).parameters?.[ENV_PARAMS[node.text]]?.getText(file) === 'env: Env';
      if (!pinned) out.push(`${name}: ${node.text} may only be declared in index.ts, as a function taking \`env: Env\``);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return out;
}

/**
 * workerd serves the main module's named exports too: a plain object with a fetch method would be
 * an entrypoint that receives the bindings under any name (third review of #674, R3-RT-1). So
 * index.ts exports only types, functions, and constants that are plain literals; no class, no
 * object, no re-export, and an exported function is only ever called.
 */
function exportFindings(name: string, src: string): string[] {
  const file = ts.createSourceFile('check.ts', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const out: string[] = [];
  const exported = new Set<string>();
  const literal = (e: ts.Expression | undefined): boolean =>
    !!e &&
    (ts.isStringLiteral(e) ||
      ts.isNumericLiteral(e) ||
      ts.isNoSubstitutionTemplateLiteral(e) ||
      e.kind === ts.SyntaxKind.TrueKeyword ||
      e.kind === ts.SyntaxKind.FalseKeyword ||
      (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(e.operand)));
  for (const st of file.statements) {
    const mods = ts.canHaveModifiers(st) ? (ts.getModifiers(st) ?? []) : [];
    if (ts.isExportDeclaration(st)) {
      if (!st.isTypeOnly) out.push(`${name}: export lists and re-exports are not allowed`);
      continue;
    }
    if (ts.isExportAssignment(st) || !mods.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) || mods.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)) continue;
    if (ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st)) continue;
    if (ts.isFunctionDeclaration(st) && st.name) {
      exported.add(st.name.text);
      continue;
    }
    if (ts.isVariableStatement(st) && st.declarationList.flags & ts.NodeFlags.Const && st.declarationList.declarations.every((d) => ts.isIdentifier(d.name) && literal(d.initializer))) continue;
    if (name === 'index.ts') out.push(`${name}: exports only types, functions and literal constants: \`${st.getText(file).split('\n')[0]}\``);
  }
  // An exported function is only called, never used as a value: no alias and no property set on it
  // (runDaily.fetch = …), which could make it another handler. No other file imports index.ts.
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && /(?:^|\/)index(?:\.ts)?$/.test(node.moduleSpecifier.text)) out.push(`${name}: imports index.ts`);
    if (name === 'index.ts' && ts.isIdentifier(node) && (exported.has(node.text) || Object.hasOwn(ENV_PARAMS, node.text))) {
      const p = node.parent;
      const ok = (ts.isFunctionDeclaration(p) && p.name === node) || (ts.isCallExpression(p) && p.expression === node) || ts.isTypeQueryNode(p) || (ts.isPropertyAccessExpression(p) && p.name === node) || (ts.isPropertyAssignment(p) && p.name === node) || (ts.isPropertySignature(p) && p.name === node) || (ts.isMethodDeclaration(p) && p.name === node);
      if (!ok) out.push(`${name}: ${node.text} used other than by a call: \`${p.getText(file).split('\n')[0]}\``);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return out;
}

/**
 * The queue rules of #601 (resource plan deadLetterQueues[0].metricsBinding:
 * metrics-only, sendCalls forbidden). INTEL_DLQ_METRICS and INTEL_QUEUE are
 * named only in index.ts, each in exactly the listed forms, so the
 * dead-letter binding is named nowhere but readDlqMetrics (which calls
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
  // here; it cannot reach the dead-letter binding by name, which only readDlqMetrics receives (below).
  // Code holding INTEL_QUEUE could still reach a method the two bindings share through their
  // prototype; the prototype bans in syntaxFindings are a backstop for that, not a proof (R5-PROTO-1).
  if (/send/i.test(sends)) out.push(`${name}: send or sendBatch outside its listed places`);
  // The dead-letter binding's type (a brand with no methods) is named only where listed, so nothing
  // else accepts it, and readDlqMetrics, the one function that does, only calls metrics() through
  // DlqMetricsReader, which is named nowhere else.
  const counts = (re: RegExp) => (src.match(re) ?? []).length;
  const expected = (table: Record<string, number>) => table[name] ?? 0;
  if (counts(/\bDlqMetricsBinding\b/g) !== expected({ 'queue.ts': 2, 'index.ts': 2 })) out.push(`${name}: DlqMetricsBinding named outside its listed places`);
  if (counts(/\bDlqMetricsReader\b/g) !== expected({ 'queue.ts': 2 })) out.push(`${name}: DlqMetricsReader named outside readDlqMetrics`);
  const reader = /export async function readDlqMetrics\(binding: DlqMetricsBinding\): Promise<DlqMetrics> \{\s*return \(binding as unknown as DlqMetricsReader\)\.metrics\(\);\s*\}/g;
  if (counts(reader) !== expected({ 'queue.ts': 1 })) out.push(`${name}: readDlqMetrics must only return metrics()`);
  if (counts(/\breadDlqMetrics\b/g) !== expected({ 'queue.ts': 1, 'index.ts': 2 })) out.push(`${name}: readDlqMetrics used outside its listed places`);
  // Owner approvals are written by the owner in the D1 console, never by the Worker. In src/ the
  // approvals table is named only inside the three reviewed statements below (in queue.ts); the name
  // anywhere else (quoted, bracketed, schema-qualified, escaped, or in a changed statement) fails.
  // Best effort only: a name assembled at run time ('dlq_re' + 'plays') is not seen. The structural
  // fix keeps approvals out of the Worker's reach and is an owner decision (third review of #674).
  const reviewed = name === 'queue.ts' ? Object.values(APPROVAL_SQL) : [];
  if (decodedStrings(src).some((t) => /replays/i.test(t) && !reviewed.includes(t)) || namesAndPatterns(src).some((t) => /dlq_?replays/i.test(t))) {
    out.push(`${name}: names the approvals table (dlq_replays) outside its reviewed statements`);
  }
  out.push(...entryFindings(name, src));
  return out;
}

/** The only statements that name the approvals table: read, mark sent once, and the stuck sweep's guard. */
export const APPROVAL_SQL: Record<string, string> = {
  APPROVALS_SQL:
    "SELECT r.batch_id, r.kind, r.seq, l.state, l.seq AS lseq, o.payload FROM dlq_replays r JOIN batch_lifecycle l ON l.batch_id = r.batch_id AND l.kind = r.kind JOIN outbox o ON o.batch_id = r.batch_id AND o.kind = r.kind WHERE r.sent_at IS NULL AND ((l.state = 'dead-lettered' AND l.seq = r.seq) OR (l.state = 'queued' AND l.seq = r.seq + 1)) ORDER BY r.approved_at, r.batch_id, r.kind LIMIT ?1",
  APPROVAL_SENT_SQL: 'UPDATE dlq_replays SET sent_at = ?4 WHERE batch_id = ?1 AND kind = ?2 AND seq = ?3 AND sent_at IS NULL',
  STUCK_SQL:
    "SELECT l.batch_id, l.kind, l.seq FROM batch_lifecycle l WHERE l.state = 'queued' AND l.updated_at < ?1 AND NOT EXISTS (SELECT 1 FROM dlq_replays r WHERE r.batch_id = l.batch_id AND r.kind = l.kind AND r.seq = l.seq - 1 AND (r.sent_at IS NULL OR r.sent_at >= ?1)) ORDER BY l.updated_at LIMIT ?2",
};

/** Identifiers and regular expression literals: a name can reach a string through `.name`, `Object.keys` or `.source` (R4-SCAN-1). */
function namesAndPatterns(src: string): string[] {
  const file = ts.createSourceFile('check.ts', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) out.push(ts.idText(node as ts.Identifier));
    if (ts.isRegularExpressionLiteral(node)) out.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return out;
}

/** Every string and template text in the source, decoded (escapes resolved), as the program sees it. */
function decodedStrings(src: string): string[] {
  const file = ts.createSourceFile('check.ts', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) out.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return out;
}

/**
 * The Worker's handlers are where Cloudflare passes the bindings in, under any parameter name.
 * index.ts must export exactly these three, each taking the bindings as `env: Env` and, for the
 * two arrow forms, handing them straight to the listed function; no other file has a default
 * export. Everything after that is covered by the env rules above (#674 review).
 */
export const ENTRY_HANDLERS: Record<string, string> = {
  scheduled: 'scheduled: (controller: { cron: string; scheduledTime: number; }, env: Env) => runDaily(controller, env)',
  queue: 'queue: (batch: MessageBatchLike, env: Env) => runQueue(batch, env)',
  fetch: 'request: Request, env: Env, ctx?: WaitUntil',
};

function entryFindings(name: string, src: string): string[] {
  const file = ts.createSourceFile('check.ts', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const defaults = file.statements.filter((st) => ts.isExportAssignment(st) || (ts.canHaveModifiers(st) && ts.getModifiers(st)?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)));
  if (name !== 'index.ts') return defaults.length ? [`${name}: only index.ts has a default export`] : [];
  const out: string[] = [];
  const entry = defaults.length === 1 && ts.isExportAssignment(defaults[0]) && ts.isObjectLiteralExpression(defaults[0].expression) ? defaults[0].expression : null;
  if (!entry) return [`${name}: the default export must be one object literal`];
  const seen = entry.properties.map((p) => {
    const key = p.name && ts.isIdentifier(p.name) ? p.name.text : '?';
    const flat = (t: string) => t.replace(/\s+/g, ' ');
    if (key === 'fetch' && ts.isMethodDeclaration(p)) return flat(p.parameters.map((x) => x.getText(file)).join(', ')) === ENTRY_HANDLERS.fetch ? key : `${key}!`;
    return ts.isPropertyAssignment(p) && flat(p.getText(file)) === ENTRY_HANDLERS[key] ? key : `${key}!`;
  });
  if (seen.join() !== Object.keys(ENTRY_HANDLERS).join()) out.push(`${name}: the default export's handlers are not the pinned ones: ${seen.join(', ')}`);
  return out;
}
