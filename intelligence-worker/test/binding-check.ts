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

import { createHash } from 'node:crypto';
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

/**
 * The functions `env` may be passed to, and the position of their env parameter. Every declaration
 * of these names is a function in index.ts whose parameter there is written `env: Env`, so the env
 * rules above apply inside it (callerFindings). The calls allowed to pass `env` are derived from
 * this table, so the two cannot drift apart (fourth review of #674, R4-SYNC-1): to pass env to a
 * new function, add it here, and its declaration is then pinned too.
 */
export const ENV_PARAMS: Record<string, number> = { registryFor: 0, depsFor: 0, alertOwner: 0, runDaily: 1, runDlqMonitor: 1, runQueue: 1 };

/**
 * Functions that receive a binding, by their home file: each is declared only there, as a top-level
 * function, and imported only from there under its own name. A local function of the same name
 * (shadowing the real one) or an aliased import fails (fourth review of #674, R4-SHADOW-1).
 */
/** The reviewed Env interface of index.ts, whitespace collapsed. A new member is a new binding to review. */
const ENV_INTERFACE =
  'export interface Env { INTEL_DB: D1Batchable; INTEL_KEYS: KeysBinding; INTEL_QUARANTINE: R2Readable; INTEL_OBJECTS: VerifiedObjectBucket; INTEL_QUEUE: QueueProducer; INTEL_DLQ_METRICS: DlqMetricsBinding; INTEL_OWNER_ALERT?: { send(message: unknown): Promise<void> }; INTEL_ALERT_FROM?: string; INTEL_ALERT_TO?: string; }';

/**
 * The reviewed src/lockdown.ts, by SHA-256 of its text, and the first statement of index.ts, which runs it
 * before every other module (thirteenth review of #674, R13-GRAPH-PROTO-1).
 */
/**
 * The whole entry module, by SHA-256 of its text without comments, whitespace collapsed (fifth review
 * of #679, PIN-MUT-CONFIG-1 and -2). Pinning the run functions and what they reach left the rest of
 * index.ts free: a top-level statement could change the state they read (an own `includes` on
 * `config.kinds`), and the unpinned fetch body could keep a binding for later. Every change to index.ts
 * now needs a new digest, which a reviewer sees. The rules below still run; the test runs its probes
 * with this pin off so each rule is shown to stand on its own.
 */
export const INDEX_SHA256 = '64a327330598990d5005839fc1d5a0ea39c686a304d1717212bb5aeb4db868dc';
export const indexDigest = (text: string) => createHash('sha256').update(withoutComments(text).replace(/\s+/g, ' ').trim()).digest('hex');
/**
 * The whole metrics-only Worker (dlq-metrics/index.ts), pinned the same way. It alone holds a binding
 * that can send to the dead-letter queue, so any change to its code needs a review and a new digest.
 */
export const METRICS_WORKER_SHA256 = '286552582739b2cace173da561f11657c0a0cbd035f6e88e96521427c9f8b09c';
/** The owner's replay approval key and the check that uses it (approvals.ts), pinned the same way: a new key is a reviewed change. */
export const APPROVALS_SHA256 = 'cfb12a32f9d55c86475e7b493ae542887cffefddeb6190e91f588ea76d86d134';
export const LOCKDOWN_SHA256 = '56baba0b4a708fecaaaa1cf81bb9d597b31b2354e8534fcc46a08e72c1b0e472';
const LOCKDOWN_IMPORT = "import './lockdown.ts';";

export const HOMES: Record<string, string> = { readDlqMetrics: 'queue.ts', dispatchOutbox: 'queue.ts', checkApproval: 'approvals.ts', readOnlyD1: 'stores.ts', promoteVerified: 'objects.ts', reportRetention: 'objects.ts' };

/**
 * Syntax the name scan cannot see through: an identifier spelled with a
 * Unicode escape (`INTEL\u005fKEYS` is the identifier INTEL_KEYS), and the
 * `any` type, which erases the KeysBinding brand.
 */
const REACH_AROUND = new Set(['arguments', 'Reflect', 'globalThis', 'self', 'window', 'global', 'eval', 'Function', 'Proxy', 'structuredClone']);
/**
 * Reflection that walks an object's members or prototype: refused as an identifier, a property or
 * destructuring name, or a string, anywhere in src/ (#674 reviews 2 to 6, R6-PROTO-1). `Object`
 * itself is used only as `Object.<name>` with a name from OBJECT_ALLOWED: no alias, no element access.
 */
const REFLECTIVE = new Set([
  'values', 'entries', 'assign', 'fromEntries', 'getOwnPropertyDescriptor', 'getOwnPropertyDescriptors', 'getOwnPropertyNames',
  'getOwnPropertySymbols', 'defineProperty', 'defineProperties', 'getPrototypeOf', 'setPrototypeOf',
  '__lookupGetter__', '__lookupSetter__', '__defineGetter__', '__defineSetter__',
]);
const OBJECT_ALLOWED = new Set(['keys', 'hasOwn', 'freeze']);
/**
 * Built-in globals of the Worker's isolate. workerd's own binding wrappers run in that isolate and
 * use them (the D1 wrapper builds each request with JSON.stringify), so replacing one would let
 * src/ rewrite a binding's traffic after every check (eleventh review of #674, R11-JSONHOOK-1).
 * Each may only be read through a member (`JSON.parse`), called, constructed, or named as a type,
 * an instanceof target or an extends base: never written, deleted, aliased, passed or shadowed.
 */
const BUILTINS = new Set([
  'JSON', 'Array', 'Object', 'Promise', 'Response', 'Request', 'Headers', 'fetch', 'URL', 'URLSearchParams', 'TextEncoder', 'TextDecoder',
  'Symbol', 'Map', 'Set', 'WeakMap', 'WeakSet', 'WeakRef', 'FinalizationRegistry', 'Error', 'TypeError', 'RangeError', 'SyntaxError',
  'ReferenceError', 'EvalError', 'URIError', 'AggregateError', 'String', 'Number', 'Boolean', 'BigInt', 'Math', 'Date', 'RegExp', 'Intl',
  'crypto', 'console', 'atob', 'btoa', 'ArrayBuffer', 'SharedArrayBuffer', 'DataView', 'Atomics', 'Uint8Array', 'Int8Array',
  'Uint8ClampedArray', 'Uint16Array', 'Int16Array', 'Uint32Array', 'Int32Array', 'Float32Array', 'Float64Array', 'BigInt64Array',
  'BigUint64Array', 'Iterator', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'WebAssembly',
  'encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI', 'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'caches',
  'navigator', 'scheduler', 'performance', 'Event', 'EventTarget', 'AbortController', 'AbortSignal', 'Blob', 'File', 'FormData',
  'ReadableStream', 'WritableStream', 'TransformStream', 'CompressionStream', 'DecompressionStream', 'WebSocket', 'HTMLRewriter',
]);
/**
 * Members that reach an object's prototype: code holding one binding could hook a method another
 * shares (fifth review of #674, R5-PROTO-1). For the dead-letter queue the fix is structural since the
 * metrics-only Worker: this Worker holds no producer on it. The bans stay for the other bindings.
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
    // A private name's text keeps its `#`: `#getPrototypeOf` is checked as getPrototypeOf (R7-COV-1).
    const word = ts.isIdentifier(node) ? ts.idText(node) : ts.isPrivateIdentifier(node) ? ts.idText(node).slice(1) : ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node) ? node.text : null;
    if (word !== null && REFLECTIVE.has(word)) out.push(`${name}: ${word} is not allowed in src/`);
    if (word !== null && PROTOTYPE_MEMBERS.has(word)) out.push(`${name}: prototype access is not allowed in src/`);
    if (ts.isIdentifier(node) && node.text === 'Object' && !(ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node && OBJECT_ALLOWED.has(node.parent.name.text))) {
      out.push(`${name}: Object is used only as Object.keys, Object.hasOwn or Object.freeze`);
    }
    // `this` only in a class member: the nearest function that binds `this` (an arrow does not) is a
    // method, accessor or constructor of a class and the `this` is in its body or parameters, or it sits
    // in a class field initializer or static block (R5-PROTO-1, R6-THIS-1). A method's computed name and
    // its decorators run in the scope around the class, so they are not inside it (R7-THIS-1).
    if (node.kind === ts.SyntaxKind.ThisKeyword) {
      let at: ts.Node = node;
      let ok = false;
      for (let up: ts.Node | undefined = node.parent; up; at = up, up = up.parent) {
        // A class field initializer or static block: its `this` is the class or the instance.
        if (ts.isClassStaticBlockDeclaration(up) || (ts.isPropertyDeclaration(up) && up.initializer === at)) {
          ok = true;
          break;
        }
        if (ts.isFunctionLike(up) && !ts.isArrowFunction(up)) {
          const member = ts.isMethodDeclaration(up) || ts.isGetAccessorDeclaration(up) || ts.isSetAccessorDeclaration(up) || ts.isConstructorDeclaration(up);
          ok = member && ts.isClassLike(up.parent) && (at === (up as ts.FunctionLikeDeclarationBase).body || ts.isParameter(at));
          break;
        }
      }
      if (!ok) out.push(`${name}: this outside a class member`);
    }
    if (ts.isIdentifier(node) && BUILTINS.has(node.text) && !builtinUseOk(node)) out.push(`${name}: ${node.text} is used other than by a read of its members, a call or a type (R11-JSONHOOK-1)`);
    // Ambient declarations: only a brand (`declare const x: unique symbol;`) and the module typings of
    // shared.d.ts. `declare global` or an ambient function could stand in for a pinned declaration
    // while the real one sits elsewhere (eighth review of #674, R8-AMBIENT-1).
    if (ts.isModuleDeclaration(node)) {
      if (name !== 'shared.d.ts' || !ts.isStringLiteral(node.name)) out.push(`${name}: module or global declarations are not allowed in src/`);
    } else if (ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)) {
      const brand = ts.isVariableStatement(node) && node.declarationList.declarations.every((d) => !!d.type && ts.isTypeOperatorNode(d.type) && d.type.operator === ts.SyntaxKind.UniqueKeyword);
      if (!brand) out.push(`${name}: declare is used only for a unique symbol brand`);
    }
    // Decorators run in the scope around the class, with that scope's `this` (R7-THIS-1); src/ uses none.
    if (ts.isDecorator(node)) out.push(`${name}: decorators are not allowed in src/`);
    // Only reviewed modules: the Worker's env reaches src/ only through the default export's handlers (pinned in
    // index.ts), never as the cloudflare:workers module, which no longer needs a ban of its own (R12-IMPORT-1).
    out.push(...importFinding(name, file, node, SRC_IMPORTS));
    // The matrix's objects are the ones `config` is built from: only the pinned entry module may hold them (fifth review of #679).
    if (name !== 'index.ts' && ts.isStringLiteral(node) && node.text === MATRIX_IMPORT) out.push(`${name}: only index.ts imports the authority matrix`);
    ts.forEachChild(node, visit);
  };
  visit(file);
  const dynamic = PINNED_DYNAMIC_IMPORT[name];
  if (dynamic && text.split(dynamic).length !== 2) out.push(`${name}: expected exactly one ${dynamic}`);
  return out;
}

/**
 * Modules outside src/ that src/ imports, exactly as written (twelfth review of #674, R12-IMPORT-1). Each is
 * bundled into the Worker and runs in its isolate, so it is scanned too: see graphFindings and the module
 * graph walk in the test. Within src/, an import names a sibling `./<name>.ts`.
 */
const MATRIX_IMPORT = '../../docs/intelligence/authority-matrix.json';
export const OUTSIDE_IMPORTS = new Set([
  '../../scripts/intelligence/bounded-input.mjs',
  '../../scripts/intelligence/redact.mjs',
  '../../scripts/intelligence/schemas.mjs',
  '../../docs/intelligence/authority-matrix.json',
]);
const SRC_IMPORTS = (spec: string) => /^\.\/[a-z][a-z0-9-]*\.ts$/.test(spec) || OUTSIDE_IMPORTS.has(spec);
/**
 * The Node modules the scanned scripts use, and the names each may import, by name only (no default,
 * namespace or renamed import). Anything else is refused: node:vm or node:module, and names that hand
 * out an isolate global under another name, such as node:crypto's webcrypto, whose subtle is the
 * global crypto.subtle (thirteenth review of #674, R13-GRAPH-NODEALIAS-1).
 */
const NODE_EXPORTS: Record<string, readonly string[]> = {
  'node:crypto': ['createHash', 'randomBytes'],
  'node:fs': ['closeSync', 'createReadStream', 'fsyncSync', 'openSync', 'readFileSync', 'renameSync', 'rmSync', 'writeSync'],
  'node:fs/promises': ['lstat', 'readFile', 'readdir', 'writeFile'],
  'node:path': ['basename', 'dirname', 'join', 'resolve'],
  'node:url': ['fileURLToPath', 'pathToFileURL'],
  'node:util': ['types'],
  'node:zlib': ['crc32', 'gunzipSync', 'inflateRawSync'],
};
const GRAPH_IMPORTS = (spec: string) => /^\.\/[a-z][a-z0-9-]*\.mjs$/.test(spec) || Object.hasOwn(NODE_EXPORTS, spec);
/** index.ts loads cloudflare:email lazily so the tests run without it: the one dynamic import in src/, written exactly so. */
const PINNED_DYNAMIC_IMPORT: Record<string, string> = { 'index.ts': "import('cloudflare:email' as string)" };

/**
 * One node's import finding: every static import or re-export names an allowed module, and there is no
 * import-equals, require, or dynamic import but the one pinned above. A module that is not scanned could
 * replace a built-in before src/ runs (R12-UNSCANNED-1).
 */
function importFinding(name: string, file: ts.SourceFile, node: ts.Node, allowed: (spec: string) => boolean): string[] {
  if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
    const spec = node.moduleSpecifier;
    if (!ts.isStringLiteral(spec) || !allowed(spec.text)) return [`${name}: imports a module that is not scanned: ${spec.getText(file)}`];
  }
  if (ts.isImportEqualsDeclaration(node)) return [`${name}: import = require is not allowed`];
  if (ts.isIdentifier(node) && node.text === 'require') return [`${name}: require is not allowed`];
  if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.getText(file) !== PINNED_DYNAMIC_IMPORT[name]) return [`${name}: dynamic import is not allowed: ${node.getText(file).split('\n')[0]}`];
  return [];
}

/**
 * Findings for one module of the graph src/ imports from outside src/ (a .mjs file under scripts/), by
 * its path from the repository root (twelfth review of #674, R12-UNSCANNED-1). These modules are shared
 * with the offline scripts and other sessions edit them, so they are held to the rules that guard the
 * isolate, not to the whole src/ rule set (they walk JSON with Object.entries and check plain objects with
 * Reflect.ownKeys and getPrototypeOf, which src/ may not): no built-in written, deleted or shadowed, no
 * prototype written, no global object, eval, Function or Proxy, no prototype setter, defineProperty and
 * assign only onto a local, Reflect only to read keys and descriptors, and imports only of sibling .mjs
 * files and the listed Node modules. A built-in may still be held as a value here (`.map(String)`).
 */
export function graphFindings(name: string, text: string): string[] {
  if (!name.endsWith('.mjs')) return [`${name}: not a .mjs module, so not scanned`];
  // A one-file program, so each identifier resolves to its declaration in scope (a local `types` is not the import).
  const host = ts.createCompilerHost({ allowJs: true, noLib: true, noResolve: true });
  const sourceFile = ts.createSourceFile('/check.mjs', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  host.getSourceFile = (f) => (f === '/check.mjs' ? sourceFile : undefined);
  const checker = ts.createProgram(['/check.mjs'], { allowJs: true, noLib: true, noResolve: true, types: [] }, host).getTypeChecker();
  const file = sourceFile;
  const out: string[] = [];
  // The same bundler annotations as under src/ (PIN-PURE-1): these modules are bundled too.
  if (/[@#]__[A-Z_]+__/.test(text)) out.push(`${name}: a bundler annotation (@__PURE__ and the like) changes the build without changing the reviewed text`);
  // The bindings of node: imports: their members are never written or deleted (`types.isProxy = f`).
  const nodeSymbols = new Set<ts.Symbol>();
  for (const st of file.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || !Object.hasOwn(NODE_EXPORTS, st.moduleSpecifier.text)) continue;
    const clause = st.importClause;
    const named = clause?.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements : null;
    if (!clause || clause.name || !named) {
      out.push(`${name}: a node: module is imported only by name: ${st.getText(file)}`);
      continue;
    }
    for (const el of named) {
      if (el.propertyName || !NODE_EXPORTS[st.moduleSpecifier.text].includes(el.name.text)) out.push(`${name}: ${st.moduleSpecifier.text} may not be imported as ${el.getText(file)}`);
      const symbol = checker.getSymbolAtLocation(el.name);
      if (symbol) nodeSymbols.add(symbol);
    }
  }
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.getText(file) !== node.text) out.push(`${name}: identifier written with an escape: ${node.text}`);
    out.push(...importFinding(name, file, node, GRAPH_IMPORTS));
    if (ts.isIdentifier(node) && !isMemberName(node) && nodeSymbols.has(checker.getSymbolAtLocation(node)!)) {
      const top = chainTop(node);
      if (assignmentTarget(top) || ts.isDeleteExpression(top.parent)) out.push(`${name}: ${node.text}, imported from a node: module, is written or deleted`);
    }
    if (ts.isIdentifier(node) && REACH_AROUND.has(node.text) && node.text !== 'Reflect' && !isMemberName(node)) out.push(`${name}: ${node.text} is not allowed in the Worker's modules`);
    if (ts.isIdentifier(node) && node.text === 'Reflect' && !(ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node && ['ownKeys', 'getOwnPropertyDescriptor'].includes(node.parent.name.text) && ts.isCallExpression(node.parent.parent) && node.parent.parent.expression === node.parent)) {
      out.push(`${name}: Reflect is used only as Reflect.ownKeys(…) or Reflect.getOwnPropertyDescriptor(…)`);
    }
    const word = ts.isIdentifier(node) || ts.isPrivateIdentifier(node) ? ts.idText(node).replace(/^#/, '') : ts.isStringLiteralLike(node) ? node.text : null;
    if (word !== null && GRAPH_SETTERS.has(word)) out.push(`${name}: ${word} is not allowed in the Worker's modules`);
    if ((word === 'defineProperty' || word === 'assign') && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node && ts.isCallExpression(node.parent.parent) && node.parent.parent.expression === node.parent && localTarget(node.parent.parent.arguments[0]))) {
      out.push(`${name}: ${word} is used only as a call onto a local variable`);
    }
    // The src/ rule for built-ins, with one exception for code these modules already have: String, Number
    // or Boolean as the only argument of an array callback (`.map(Number)`), which hands the built-in to
    // Array.prototype.map and nothing else.
    if (ts.isIdentifier(node) && BUILTINS.has(node.text) && !builtinUseOk(node) && !arrayCallback(node)) out.push(`${name}: ${node.text} is used other than by a read of its members, a call or a type (R11-JSONHOOK-1)`);
    // A prototype reached from any value is only compared or read through: never written, deleted or held
    // (`[].constructor.prototype.map = f`, `const p = x.__proto__; p.y = f`).
    if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && PROTOTYPE_MEMBERS.has(node.text) && (ts.isPropertyAccessExpression(node.parent) || ts.isElementAccessExpression(node.parent)) && node.parent.expression !== node) {
      const top = chainTop(node.parent);
      // aliased refuses every other context (a delete operand among them); ++x and --x are its unary exception.
      if (assignmentTarget(top) || aliased(top)) out.push(`${name}: a prototype is written, deleted or held: ${top.getText(file).split('\n')[0]}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return out;
}

/** Members that set a prototype or install an accessor, refused in the Worker's modules under any spelling. */
const GRAPH_SETTERS = new Set(['setPrototypeOf', 'defineProperties', '__defineGetter__', '__defineSetter__']);

/**
 * `xs.slice(0, 6).map(Number)`: String, Number or Boolean as the one argument of an array method that only
 * calls it, on a receiver that is evidently an array: an array literal or the result of an array method.
 * An object's own `map` could hand the built-in back (`o.map(String).raw = f`, R13-ARRAYCB-1); the lockdown
 * refuses that write at run time in any case.
 */
function arrayCallback(id: ts.Identifier): boolean {
  const call = id.parent;
  if (!['String', 'Number', 'Boolean'].includes(id.text) || !ts.isCallExpression(call) || call.arguments.length !== 1 || call.arguments[0] !== id) return false;
  if (!ts.isPropertyAccessExpression(call.expression) || !['map', 'filter', 'every', 'some', 'find', 'findIndex'].includes(call.expression.name.text)) return false;
  const receiver = call.expression.expression;
  const arrayCall = ts.isCallExpression(receiver) && ts.isPropertyAccessExpression(receiver.expression) && ['slice', 'map', 'filter', 'concat', 'split'].includes(receiver.expression.name.text);
  return ts.isArrayLiteralExpression(receiver) || arrayCall;
}

/** A name in member position (`x.JSON`, `{ Map: 1 }`, a method named fetch), not the global. */
function isMemberName(id: ts.Identifier): boolean {
  const up = id.parent as ts.Node & { name?: ts.Node };
  return (ts.isPropertyAccessExpression(up) || ts.isPropertyAssignment(up) || ts.isMethodDeclaration(up) || ts.isGetAccessorDeclaration(up) || ts.isSetAccessorDeclaration(up) || ts.isPropertyDeclaration(up)) && up.name === id;
}

/**
 * The first argument of defineProperty or assign: a plain name. A built-in or a global object there is
 * refused by its own rule (a built-in passed as an argument, globalThis anywhere).
 */
function localTarget(e: ts.Expression | undefined): boolean {
  return !!e && ts.isIdentifier(e);
}

/** The top of the member chain from this node up, through parentheses and type assertions. */
function chainTop(n: ts.Node): ts.Node {
  for (;;) {
    const p = n.parent;
    const wraps = ts.isParenthesizedExpression(p) || ts.isAsExpression(p) || ts.isTypeAssertionExpression(p) || ts.isNonNullExpression(p) || ts.isSatisfiesExpression(p);
    if (!wraps && !((ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p)) && p.expression === n)) return n;
    n = p;
  }
}

/** Findings for one file under src/ (its path relative to src/): an empty list means it passes. */
export function bindingFindings(name: string, text: string, opts: { pinIndex?: boolean } = {}): string[] {
  // Only .ts sources may sit under src/: anything else could be bundled without being scanned.
  if (!name.endsWith('.ts') || /\.(?:m|c)ts$/.test(name)) return [`${name}: not a .ts source, so not scanned`];
  // lockdown.ts must use reflection, so it is pinned by digest instead of scanned: a change to it is a change to review.
  if (name === 'lockdown.ts') return createHash('sha256').update(text).digest('hex') === LOCKDOWN_SHA256 ? [] : [`${name}: differs from the reviewed lockdown (update LOCKDOWN_SHA256 only with a review)`];
  const findings: string[] = [];
  const pinned = PINNED_PROTOTYPE_USE[name];
  if (pinned) text = text.replace(pinned, 'true');
  const src = withoutComments(text);
  findings.push(...syntaxFindings(name, text));
  if (name === 'index.ts') {
    const first = ts.createSourceFile('index.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS).statements[0];
    if (!first || first.getText() !== LOCKDOWN_IMPORT) findings.push(`${name}: the first statement must be ${LOCKDOWN_IMPORT}`);
    if (opts.pinIndex !== false && indexDigest(text) !== INDEX_SHA256) findings.push(`${name}: differs from the reviewed entry module (update INDEX_SHA256 only with a review)`);
  }
  if (name === 'approvals.ts' && opts.pinIndex !== false && indexDigest(text) !== APPROVALS_SHA256) findings.push(`${name}: differs from the reviewed approval check (update APPROVALS_SHA256 only with a review)`);
  // tsc is the second layer: no directive may silence it (R8-REASSIGN-1). tsc honours @ts-nocheck in any
  // letter case (R9-TSDIR-1), so any `@ts-` in any case is refused, in comments, strings or code alike.
  if (/@ts-/i.test(text)) findings.push(`${name}: a @ts- directive silences the type check`);
  // Bundler annotations live in comments, which the digests drop, yet esbuild acts on them: a @__PURE__
  // call can be removed from a minified build, freeze and all (sixth review of #679, PIN-PURE-1).
  if (/[@#]__[A-Z_]+__/.test(text)) findings.push(`${name}: a bundler annotation (@__PURE__ and the like) changes the build without changing the reviewed text`);
  // The name itself, strings included, appears only in the allowed places.
  const allowed = name === 'index.ts' ? ['INTEL_KEYS: KeysBinding;', 'readOnlyD1(env.INTEL_KEYS)'] : name === 'stores.ts' ? ["'INTEL_KEYS is read-only: one SELECT statement only'"] : [];
  let rest = src;
  for (const ok of allowed) {
    if (rest.split(ok).length - 1 !== 1) findings.push(`${name}: expected exactly one ${ok}`);
    rest = rest.replace(ok, '');
  }
  if (/INTEL_KEYS|KEYS['"`]|['"`]INTEL_/.test(rest)) findings.push(`${name}: names INTEL_KEYS (or part of it) outside readOnlyD1`);
  const objectBinding = name === 'index.ts' ? [
    'INTEL_OBJECTS: VerifiedObjectBucket;',
    'promoteVerified(env.INTEL_DB, env.INTEL_QUARANTINE, env.INTEL_OBJECTS, message)',
    'reportRetention(env.INTEL_QUARANTINE, env.INTEL_OBJECTS, now, null)',
  ] : [];
  for (const form of objectBinding) {
    if (rest.split(form).length !== 2) findings.push(`${name}: expected exactly one ${form}`);
    rest = rest.replace(form, '');
  }
  if (rest.includes('INTEL_OBJECTS')) findings.push(`${name}: uses INTEL_OBJECTS`);
  findings.push(...queueFindings(name, src), ...callerFindings(name, src), ...exportFindings(name, src));
  return findings;
}

/**
 * Pins what the names in ENV_PARAMS and HOMES are bound to. Without this a caller could take the
 * bindings under another name (`runQueue(batch, b: Parameters<typeof runDaily>[1])`, third review
 * of #674, R3-BIND-1), or a local readDlqMetrics could shadow the reviewed one (R4-SHADOW-1).
 */
/** Whether this use of a built-in global leaves it as it is (R11-JSONHOOK-1). */
function builtinUseOk(id: ts.Identifier): boolean {
  const up = id.parent;
  // A property or member name, not the global: `x.JSON`, `{ Map: 1 }`, a method named fetch.
  if ((ts.isPropertyAccessExpression(up) || ts.isPropertyAssignment(up) || ts.isPropertySignature(up) || ts.isPropertyDeclaration(up) || ts.isMethodDeclaration(up) || ts.isMethodSignature(up) || ts.isGetAccessorDeclaration(up) || ts.isSetAccessorDeclaration(up) || ts.isEnumMember(up)) && up.name === id) return true;
  // Types: `Map<string, number>`, `typeof fetch` in a type, `implements`/`extends` clauses.
  if (ts.isTypeReferenceNode(up) || ts.isTypeQueryNode(up) || ts.isQualifiedName(up) || ts.isExpressionWithTypeArguments(up)) return true;
  if ((ts.isCallExpression(up) || ts.isNewExpression(up)) && up.expression === id) return true;
  if (ts.isBinaryExpression(up) && up.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword && up.right === id) return true;
  // A member read: the whole chain `JSON.stringify` or `crypto.subtle.digest` is neither written nor deleted.
  // Through parentheses and type assertions too: `(JSON as T).stringify = f` writes JSON all the same.
  let top: ts.Node = id;
  let member = false;
  for (;;) {
    const p = top.parent;
    if ((ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p)) && p.expression === top) member = true;
    else if (!(ts.isParenthesizedExpression(p) || ts.isAsExpression(p) || ts.isTypeAssertionExpression(p) || ts.isNonNullExpression(p) || ts.isSatisfiesExpression(p))) break;
    top = p;
  }
  // aliased refuses a delete operand along with every other held use; assignmentTarget adds ++x and --x.
  return member && !assignmentTarget(top) && !aliased(top);
}

/**
 * Whether a built-in member chain leaves the expression as a value that can be held: an initializer,
 * an argument, a returned or yielded value, an element, a branch of `||` or `?:`. Held, its members
 * can be written under another name (`const s = crypto.subtle; s.verify = f`, twelfth review of
 * #674, R12-ALIAS-1). It is fine only when called directly or used as an operand, a key or a test.
 */
function aliased(top: ts.Node): boolean {
  const up = top.parent;
  // A primitive constant (Number.NaN, Math.PI, Number.MAX_SAFE_INTEGER) has no members to write.
  const last = ts.isPropertyAccessExpression(top) ? top.name.text : '';
  if (/^(?:[A-Z][A-Z0-9_]*|NaN)$/.test(last)) return false;
  if ((ts.isCallExpression(up) || ts.isNewExpression(up)) && up.expression === top) return false;
  // A tag: the chain is called. (The only expression child of a tagged template is its tag.)
  if (ts.isTaggedTemplateExpression(up)) return false;
  if (ts.isBinaryExpression(up)) {
    const k = up.operatorToken.kind;
    const holds = (k >= ts.SyntaxKind.FirstAssignment && k <= ts.SyntaxKind.LastAssignment) || k === ts.SyntaxKind.BarBarToken || k === ts.SyntaxKind.AmpersandAmpersandToken || k === ts.SyntaxKind.QuestionQuestionToken || k === ts.SyntaxKind.CommaToken;
    return holds;
  }
  // A template span is coerced to a string, except in a tagged template, whose tag receives it as it is (R13-TAG-SPAN-1).
  if (ts.isTemplateSpan(up)) return ts.isTaggedTemplateExpression(up.parent.parent);
  if (ts.isPrefixUnaryExpression(up) || ts.isTypeOfExpression(up) || ts.isVoidExpression(up) || ts.isComputedPropertyName(up)) return false;
  if (ts.isElementAccessExpression(up) && up.argumentExpression === top) return false;
  if ((ts.isIfStatement(up) || ts.isWhileStatement(up) || ts.isDoStatement(up) || ts.isSwitchStatement(up) || ts.isCaseClause(up)) && up.expression === top) return false;
  if (ts.isConditionalExpression(up) && up.condition === top) return false;
  if (ts.isForStatement(up) && up.condition === top) return false;
  return true;
}

/** Whether this expression is written to: assigned, compound-assigned, incremented, or a destructuring or for-in/of target. */
function assignmentTarget(e: ts.Node): boolean {
  for (;;) {
    // Through parentheses and type assertions: `([env.X] as T[]) = …` is a destructuring target all the same (R12-ASSERT-DESTRUCT-1).
    while (ts.isParenthesizedExpression(e.parent) || ts.isAsExpression(e.parent) || ts.isTypeAssertionExpression(e.parent) || ts.isNonNullExpression(e.parent) || ts.isSatisfiesExpression(e.parent)) e = e.parent;
    const up = e.parent;
    if (ts.isBinaryExpression(up)) return up.left === e && up.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && up.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
    if (ts.isPrefixUnaryExpression(up) || ts.isPostfixUnaryExpression(up)) return up.operator === ts.SyntaxKind.PlusPlusToken || up.operator === ts.SyntaxKind.MinusMinusToken;
    if (ts.isForOfStatement(up) || ts.isForInStatement(up)) return up.initializer === e;
    // Inside an array literal, a spread or an object literal's property value: a target if the literal is one.
    if (ts.isArrayLiteralExpression(up) || ts.isSpreadElement(up) || ts.isSpreadAssignment(up) || (ts.isPropertyAssignment(up) && up.initializer === e)) {
      e = ts.isPropertyAssignment(up) || ts.isSpreadAssignment(up) ? up.parent : up;
      continue;
    }
    return false;
  }
}

function callerFindings(name: string, src: string): string[] {
  const file = ts.createSourceFile('check.ts', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    const parent = node.parent as (ts.Node & { name?: ts.Node }) | undefined;
    // The producer dispatchOutbox holds is only declared as its parameter and only read as producer.<member>,
    // so it is never reassigned or shadowed and its one sendBatch line sends to INTEL_QUEUE (R5-PROTO-1, R6-PROD-1).
    if (ts.isIdentifier(node) && node.text === 'producer' && parent && !(ts.isPropertyAccessExpression(parent) && parent.name === node)) {
      const read = ts.isPropertyAccessExpression(parent) && parent.expression === node;
      const param = ts.isParameter(parent) && parent.name === node && ts.isFunctionDeclaration(parent.parent) && parent.parent.name?.text === 'dispatchOutbox';
      if (!read && !param) out.push(`${name}: producer is used other than as dispatchOutbox's parameter, read as producer.<member>`);
    }
    // Env types only a parameter named exactly `env`, or is the interface's own name, so no other name holds the bindings.
    if (ts.isIdentifier(node) && node.text === 'Env' && parent) {
      const typesEnv = ts.isTypeReferenceNode(parent) && ts.isParameter(parent.parent) && parent.parent.type === parent && ts.isIdentifier(parent.parent.name) && parent.parent.name.text === 'env';
      const declares = ts.isInterfaceDeclaration(parent) && parent.name === node && name === 'index.ts';
      if (!typesEnv && !declares) out.push(`${name}: Env used outside an env parameter`);
    }
    // Every `env` is a declared `env: Env` parameter, a static read env.NAME (env.INTEL_KEYS only as readOnlyD1's
    // argument), or the argument at its listed position of a call to a listed function, by its exact name. Checked
    // on the syntax tree, so no name that merely ends in a listed one passes (sixth review of #674, R6-UNI-1).
    if (ts.isIdentifier(node) && node.text === 'env' && parent && !(ts.isPropertyAccessExpression(parent) && parent.name === node)) {
      const declared = ts.isParameter(parent) && parent.name === node;
      // env.NAME is only read: never assigned, deleted, called or constructed as a whole, so no method
      // can be installed on env and called with env as its `this` (ninth review of #674, R9-ENVTHIS-1).
      const read = (a: ts.Node) => {
        // Through parentheses and type assertions: `(env.X as F)()` calls env.X all the same.
        while (ts.isParenthesizedExpression(a.parent) || ts.isAsExpression(a.parent) || ts.isTypeAssertionExpression(a.parent) || ts.isNonNullExpression(a.parent) || ts.isSatisfiesExpression(a.parent)) a = a.parent;
        const up = a.parent;
        const callee = (ts.isCallExpression(up) || ts.isNewExpression(up)) && up.expression === a;
        return !assignmentTarget(a) && !ts.isDeleteExpression(up) && !callee && !(ts.isTaggedTemplateExpression(up) && up.tag === a);
      };
      const member = ts.isPropertyAccessExpression(parent) && parent.expression === node && /^[A-Z][A-Z_]*$/.test(parent.name.text) && read(parent);
      const keys = member && parent.name.text === 'INTEL_KEYS';
      const call = (c: ts.Node, fn: string | null, index: number | null) =>
        ts.isCallExpression(c) && ts.isIdentifier(c.expression) && (fn === null ? Object.hasOwn(ENV_PARAMS, c.expression.text) : c.expression.text === fn) && (index === null ? c.arguments.indexOf(node as ts.Expression) === ENV_PARAMS[c.expression.text] : c.arguments.indexOf(parent as ts.Expression) === index);
      const ok = declared || (member && !keys) || (keys && call(parent.parent, 'readOnlyD1', 0)) || call(parent, null, null);
      if (!ok) out.push(`${name}: env used other than as a parameter, a static read or a listed call: \`${parent.getText(file).split('\n')[0]}\``);
    }
    // The one declaration a name in HOMES or ENV_PARAMS may have is a function declaration; any other
    // (a variable, parameter, class, a named function or class expression, an ambient form) is refused
    // by the reference rule below (R4-SHADOW-1, R7-FNEXPR-1, R8-AMBIENT-1).
    const fnDecl = !!parent && ts.isFunctionDeclaration(parent) && parent.name === node;
    // A name in HOMES or ENV_PARAMS is only declared, imported, called, or named in a type query:
    // never assigned, incremented, destructured into, aliased or exported under another name (R8-REASSIGN-1).
    if (ts.isIdentifier(node) && parent && (Object.hasOwn(HOMES, node.text) || Object.hasOwn(ENV_PARAMS, node.text))) {
      if (node.text === 'dispatchOutbox') dispatches++;
      const member = (ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent) || ts.isPropertySignature(parent)) && parent.name === node;
      const called = ts.isCallExpression(parent) && parent.expression === node;
      const declared = fnDecl || ts.isImportSpecifier(parent);
      if (!member && !called && !declared && !ts.isTypeQueryNode(parent)) out.push(`${name}: ${node.text} is used other than by a call`);
    }
    if (ts.isIdentifier(node) && ts.isImportSpecifier(node.parent) && Object.hasOwn(HOMES, node.text)) {
      const spec = node.parent;
      const from = spec.parent.parent.parent.moduleSpecifier;
      const home = HOMES[node.text];
      if (spec.propertyName || !ts.isStringLiteral(from) || from.text !== `./${home}`) out.push(`${name}: ${node.text} may only be imported from ./${home} under its own name`);
    } else if (ts.isIdentifier(node) && Object.hasOwn(HOMES, node.text) && fnDecl) {
      if (name !== HOMES[node.text] || parent!.parent !== file) out.push(`${name}: ${node.text} may only be declared at the top level of ${HOMES[node.text]}`);
    } else if (ts.isIdentifier(node) && Object.hasOwn(ENV_PARAMS, node.text) && fnDecl) {
      // A top-level function of index.ts whose listed parameter is written `env: Env`.
      // No `this` parameter: it is erased at run time, so it would shift the pinned position by one (R10-THISPARAM-1).
      const noThis = !(parent as ts.FunctionDeclaration).parameters.some((p) => ts.isIdentifier(p.name) && p.name.text === 'this');
      const pinned = name === 'index.ts' && parent!.parent === file && noThis && (parent as ts.SignatureDeclarationBase).parameters?.[ENV_PARAMS[node.text]]?.getText(file) === 'env: Env';
      if (!pinned) out.push(`${name}: ${node.text} may only be declared in index.ts, as a function taking \`env: Env\``);
    }
    ts.forEachChild(node, visit);
  };
  // dispatchOutbox is named only by its declaration in queue.ts and, in index.ts, by its import and the
  // two pinned calls, so the producer it sends to is always env.INTEL_QUEUE (R7-FNEXPR-1). Counted as
  // identifiers, so a string or comment that mentions it does not count (R8-COUNT-FP-1).
  let dispatches = 0;
  visit(file);
  // The Env interface is declared once, in index.ts, with exactly the reviewed members (R9-ENVTHIS-1).
  const envs = file.statements.filter((st) => ts.isInterfaceDeclaration(st) && st.name.text === 'Env');
  if (name === 'index.ts' && (envs.length !== 1 || envs[0].getText(file).replace(/\s+/g, ' ') !== withoutComments(ENV_INTERFACE).trim().replace(/\s+/g, ' '))) out.push(`${name}: the Env interface differs from the reviewed one`);
  const dispatchesExpected = name === 'index.ts' ? 3 : name === 'queue.ts' ? 1 : 0;
  if (dispatches !== dispatchesExpected) out.push(`${name}: expected dispatchOutbox ${dispatchesExpected} times, found ${dispatches}`);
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
 * on the dead-letter binding would need one more. Since the metrics-only
 * Worker these rules are a second layer: the binding is a service binding
 * with no send method (test/workerd.test.ts).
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
  // That binding is a service binding to the metrics-only Worker and shares no prototype with INTEL_QUEUE.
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
  // Best effort only: a name assembled at run time ('dlq_re' + 'plays') is not seen. The approval
  // itself is therefore signed by the owner, and a forged row is refused (approvals.ts).
  const reviewed = name === 'queue.ts' ? Object.values(APPROVAL_SQL) : [];
  if (decodedStrings(src).some((t) => /replays/i.test(t) && !reviewed.includes(t)) || namesAndPatterns(src).some((t) => /dlq_?replays/i.test(t))) {
    out.push(`${name}: names the approvals table (dlq_replays) outside its reviewed statements`);
  }
  // The key dispatchOutbox verifies with is the pinned one; the option that replaces it is for tests only.
  if (name !== 'queue.ts' && /approvalKey/.test(src)) out.push(`${name}: names approvalKey; only tests replace the owner's approval key`);
  out.push(...entryFindings(name, src));
  return out;
}

/** The only statements that name the approvals table: read, mark sent once, and the stuck sweep's guard. */
export const APPROVAL_SQL: Record<string, string> = {
  APPROVALS_SQL:
    "SELECT r.batch_id, r.kind, r.seq, r.approved_at, r.reason, r.signature, l.state, l.seq AS lseq, o.payload FROM dlq_replays r JOIN batch_lifecycle l ON l.batch_id = r.batch_id AND l.kind = r.kind JOIN outbox o ON o.batch_id = r.batch_id AND o.kind = r.kind WHERE r.sent_at IS NULL AND ((l.state = 'dead-lettered' AND l.seq = r.seq) OR (l.state = 'queued' AND l.seq = r.seq + 1)) ORDER BY r.approved_at, r.batch_id, r.kind LIMIT ?1 OFFSET ?2",
  APPROVAL_SENT_SQL: 'UPDATE dlq_replays SET sent_at = ?4 WHERE batch_id = ?1 AND kind = ?2 AND seq = ?3 AND sent_at IS NULL',
  STUCK_SQL:
    "SELECT l.batch_id, l.kind, l.seq FROM batch_lifecycle l WHERE l.state = 'queued' AND l.updated_at < ?1 AND NOT EXISTS (SELECT 1 FROM dlq_replays r WHERE r.batch_id = l.batch_id AND r.kind = l.kind AND r.seq = l.seq - 1 AND (r.sent_at >= ?1 OR (r.sent_at IS NULL AND r.approved_at >= ?3 AND r.approved_at <= ?4))) ORDER BY l.updated_at LIMIT ?2",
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

/**
 * Where the run functions may be called (review of #679, B1). runDaily only from the scheduled
 * handler and runQueue only from the queue handler (both pinned above); runDlqMonitor, which reads
 * no kill switch, only as runDaily's first statement, exactly DLQ_HANDOFF. So fetch, the consumer
 * or any helper cannot reach the exempt check, and no request can run it.
 */
export const ENTRY_CALLS: Record<string, string> = { runDaily: 'scheduled', runQueue: 'queue', runDlqMonitor: 'runDaily' };
export const DLQ_HANDOFF = 'if (controller.cron === DLQ_MONITOR_CRON) return runDlqMonitor(controller, env, opts);';
/**
 * Their parameter lists, exactly (as printed, whitespace collapsed). A default-parameter initializer runs before
 * the first statement, so before the handoff and the kill-switch read, and a parameter could shadow
 * a name the handoff uses (second review of #679, B1-DEFAULT-PARAM).
 */
export const ENTRY_PARAMS: Record<string, string> = {
  runDaily: 'controller: { cron: string; scheduledTime: number; }, env: Env, opts: DailyOptions = {}',
  runDlqMonitor: 'controller: { cron: string; scheduledTime: number; }, env: Env, opts: DailyOptions = {}',
  runQueue: 'batch: MessageBatchLike, env: Env, opts: { log?: (entry: Record<string, unknown>) => void; now?: () => number; } = {}',
};

/**
 * The run functions themselves, pinned by SHA-256 of their declaration as printed without comments,
 * whitespace collapsed, like lockdown.ts. The code before the kill-switch read (and the whole exempt
 * check) is otherwise covered only by behaviour tests at fixed times, so a statement that acts only
 * at the real cron hour would pass them (third review of #679, B1-BODY-PRE-KILLSWITCH). Any change to
 * these three functions fails here until the digest is updated, which a reviewer then sees.
 */
export const ENTRY_BODY_SHA256: Record<string, string> = {
  runDaily: '89ec8ab80fa42021dc3f4da6e46fc62b783df03ce13bd0071517cfbb040bb9e3',
  runDlqMonitor: '2da84e1dbf4272d0958d4e57bb95954c000ec6c61a750dab789e1f9b4d5483a9',
  runQueue: '1dc463e2bfdfc7e8a3f553e6e0131ba4d7888bf895ea253a2621781df9d793ab',
};

/**
 * What the run functions' names resolve to, followed through every top-level declaration they reach
 * (fourth review of #679, PIN-FREE-ID-1). The digests above pin their text, but `readKillSwitch` in
 * runDaily could name a local function that wraps the real import, imported under another name. So
 * each identifier the closure uses must resolve, by the type checker, to one of:
 *  - a declaration inside the function itself (covered by its digest);
 *  - a global (no declaration in the file; a top-level `const Math` would be a declaration);
 *  - a type (an interface, a type alias or a type-only import: no run-time effect);
 *  - an import of that exact name, not renamed, from the listed module;
 *  - a top-level declaration of index.ts, pinned by SHA-256 like the bodies, and followed in turn.
 * A name with more than one declaration (an overload, a merged namespace) is refused.
 */
export interface EntryClosure {
  imports: Record<string, string>;
  declarations: Record<string, string>;
  problems: string[];
}

export function entryClosure(src: string): EntryClosure {
  const host = ts.createCompilerHost({ noLib: true, noResolve: true });
  const file = ts.createSourceFile('/index.ts', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  host.getSourceFile = (f) => (f === '/index.ts' ? file : undefined);
  const checker = ts.createProgram(['/index.ts'], { noLib: true, noResolve: true, types: [] }, host).getTypeChecker();
  const flat = (t: string) => t.replace(/\s+/g, ' ');
  const out: EntryClosure = { imports: {}, declarations: {}, problems: [] };
  const topOf = (node: ts.Node): ts.Statement | null => {
    let n: ts.Node = node;
    while (n.parent && n.parent !== file) n = n.parent;
    return n.parent === file ? (n as ts.Statement) : null;
  };
  const declaredName = (st: ts.Statement): string | null => {
    if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name) return st.name.text;
    if (ts.isVariableStatement(st) && st.declarationList.declarations.length === 1 && ts.isIdentifier(st.declarationList.declarations[0].name)) return st.declarationList.declarations[0].name.text;
    return null;
  };
  const queue: ts.Statement[] = [];
  const seen = new Set<ts.Statement>();
  const follow = (st: ts.Statement) => {
    if (seen.has(st)) return;
    seen.add(st);
    queue.push(st);
  };
  for (const fn of Object.keys(ENTRY_BODY_SHA256)) {
    const decl = file.statements.find((st) => ts.isFunctionDeclaration(st) && st.name?.text === fn);
    if (decl) follow(decl);
    else out.problems.push(`${fn} not declared`);
  }
  while (queue.length) {
    const root = queue.shift()!;
    const rootName = declaredName(root);
    if (rootName === null) {
      out.problems.push(`an unnamed or multi-name top-level declaration is reached: \`${flat(root.getText(file)).slice(0, 80)}\``);
      continue;
    }
    if (!Object.hasOwn(ENTRY_BODY_SHA256, rootName)) out.declarations[rootName] = createHash('sha256').update(flat(root.getText(file))).digest('hex');
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node) && !isMemberName(node)) {
        // `{ hook }` names the value `hook`, not the property (fifth review of #679, PIN-SHORTHAND-1).
        const symbol = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
        const decls = symbol?.declarations ?? [];
        if (decls.length > 1) out.problems.push(`${node.text} has more than one declaration`);
        const d = decls[0];
        if (d && !(d.pos >= root.pos && d.end <= root.end)) {
          if (ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d) || ts.isTypeParameterDeclaration(d)) {
            // A type: no run-time effect.
          } else if (ts.isImportSpecifier(d)) {
            const from = d.parent.parent.parent.moduleSpecifier;
            if (d.isTypeOnly || d.parent.parent.isTypeOnly) {
              // A type-only import.
            } else if (d.propertyName) out.problems.push(`${node.text} is imported under another name`);
            else out.imports[node.text] = ts.isStringLiteral(from) ? from.text : '?';
          } else if (ts.isImportClause(d) || ts.isNamespaceImport(d)) {
            const imp = ts.isImportClause(d) ? d.parent : d.parent.parent;
            out.imports[node.text] = `${ts.isImportClause(d) ? 'default' : '*'} ${ts.isStringLiteral(imp.moduleSpecifier) ? imp.moduleSpecifier.text : '?'}`;
          } else {
            const st = topOf(d);
            if (!st) out.problems.push(`${node.text} resolves outside the file's statements`);
            else follow(st);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(root);
  }
  return out;
}

/** The reviewed closure of the run functions (entryClosure). Update only with a review. */
export const ENTRY_CLOSURE: Omit<EntryClosure, 'problems'> = {
  imports: {
    DISPATCH_LIMIT: './queue.ts',
    checkIngestionConfig: './verify.ts',
    claimDlqAlert: './queue.ts',
    consumeBatch: './queue.ts',
    dispatchOutbox: './queue.ts',
    matrix: 'default ../../docs/intelligence/authority-matrix.json',
    pruneNonces: './stores.ts',
    readDlqMetrics: './queue.ts',
    promoteVerified: './objects.ts',
    readKillSwitch: './stores.ts',
    reconcile: './metadata.ts',
    recordDlqStatus: './queue.ts',
    releaseDlqAlert: './queue.ts',
    reportRetention: './objects.ts',
    RETENTION_CRON: './objects.ts',
    sweepStuckQueued: './queue.ts',
  },
  declarations: {
    DAILY_CRON: 'd2307a36700a551ff9b90990ae314f024177abc29bd98f4b5a2b9447dbe4bc06',
    DAILY_DISPATCH_ROUNDS: '6694c9909bd46277834b0a2ff30639c4750cef892b390427e74ea323b78b3d33',
    DLQ_MONITOR_CRON: 'bcd55c47660034de168d7ed2f911cd025087dce3fad0fed7dfac62d7e440cfed',
    RECONCILE_GRACE_SECONDS: 'bd6c01969ccdafc38a5fdb7da65632828d1adf283cb94b629f02ad9c53ae39b0',
    RECONCILE_MAX_OBJECTS: '09a8f2507a860cef089468d2abf5e381cab1961c878e2614f4248ef65c769dac',
    RECONCILE_MAX_ROWS: '47a06fc931e12b05f14110036977c9bec568aa71827b6ca9ba7bc17178efdf08',
    STUCK_SWEEP_LIMIT: '1a1e1ead96a6cdd2d5af5f255e9cd09ce2421c8f5da5a78e5119181459adca6e',
    alertOwner: '6b284b26445221ba6982180a66ccc563a6493009f82fbc55d205635d3f56df76',
    config: '5f2626c63e57e18b7ee2c7b601f066bcb9885a2b8b319ad05db89b71da99414d',
    deepFrozen: '2dd88616c44cb3832fa1a14c6522d4d2bc8c82a2d9493115c3d8c00318bce3cf',
    consoleLog: '72864194a22a58005141ee49ee72ed851385232be52d675872b07f9b3e0a6d98',
    nowSeconds: '28c0a064595e27ee19c134b8888bc33d170c0764d05dfc61f13ae9f350b73543',
  },
};

function entryCallFindings(name: string, file: ts.SourceFile, entry: ts.ObjectLiteralExpression): string[] {
  const out: string[] = [];
  const flat = (t: string) => t.replace(/\s+/g, ' ');
  const calls: Record<string, number> = {};
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && Object.hasOwn(ENTRY_CALLS, node.expression.text)) {
      const callee = node.expression.text;
      const site = ENTRY_CALLS[callee];
      calls[callee] = (calls[callee] ?? 0) + 1;
      let ok: boolean;
      if (site === 'runDaily') {
        const ret = node.parent;
        const branch = ret?.parent;
        const body = branch?.parent;
        const fn = body?.parent;
        ok =
          ts.isReturnStatement(ret) && ts.isIfStatement(branch) && branch.thenStatement === ret && ts.isBlock(body) && body.statements[0] === branch &&
          flat(branch.getText(file)) === DLQ_HANDOFF && !!fn && ts.isFunctionDeclaration(fn) && fn.name?.text === 'runDaily' && fn.parent === file;
      } else {
        const arrow = node.parent;
        const prop = arrow?.parent;
        ok = ts.isArrowFunction(arrow) && arrow.body === node && !!prop && ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === site && prop.parent === entry;
      }
      if (!ok) out.push(`${name}: ${callee} called outside ${site === 'runDaily' ? "runDaily's first statement" : `the ${site} handler`}: \`${node.getText(file).split('\n')[0]}\``);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  for (const callee of Object.keys(ENTRY_CALLS)) if (calls[callee] !== 1) out.push(`${name}: ${callee} must be called exactly once, found ${calls[callee] ?? 0}`);
  for (const [fn, params] of Object.entries(ENTRY_PARAMS)) {
    const decls = file.statements.filter((st): st is ts.FunctionDeclaration => ts.isFunctionDeclaration(st) && st.name?.text === fn);
    if (decls.length !== 1 || flat(decls[0].parameters.map((x) => x.getText(file)).join(', ')) !== params) out.push(`${name}: ${fn}'s parameters are not the pinned ones`);
    const digest = decls.length === 1 ? createHash('sha256').update(flat(decls[0].getText(file))).digest('hex') : '';
    if (digest !== ENTRY_BODY_SHA256[fn]) out.push(`${name}: ${fn} differs from the reviewed one (update ENTRY_BODY_SHA256 only with a review)`);
  }
  const closure = entryClosure(file.text);
  for (const p of closure.problems) out.push(`${name}: the run functions' closure: ${p}`);
  const sorted = (o: Record<string, string>) => JSON.stringify(Object.keys(o).sort().map((k) => [k, o[k]]));
  if (sorted(closure.imports) !== sorted(ENTRY_CLOSURE.imports) || sorted(closure.declarations) !== sorted(ENTRY_CLOSURE.declarations))
    out.push(`${name}: what the run functions reach differs from the reviewed closure (update ENTRY_CLOSURE only with a review)`);
  return out;
}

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
  out.push(...entryCallFindings(name, file, entry));
  return out;
}

/** The modules a source imports or re-exports from, statically: the edges of the Worker's module graph (R12-UNSCANNED-1). */
export function moduleSpecifiers(name: string, text: string): string[] {
  const file = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, name.endsWith('.mjs') ? ts.ScriptKind.JS : ts.ScriptKind.TS);
  return file.statements.flatMap((st) => ((ts.isImportDeclaration(st) || ts.isExportDeclaration(st)) && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier) ? [st.moduleSpecifier.text] : []));
}
