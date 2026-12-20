// Freezes the isolate's built-ins before any other module of the Worker runs (thirteenth review of
// #674, R13-GRAPH-PROTO-1). index.ts imports this file first, and it imports nothing, so ES module
// order evaluates it before the shared scripts/intelligence modules and the rest of src/.
//
// Why: workerd runs every bundled module, and its own binding wrappers, in one isolate. A module that
// replaces a method on a built-in prototype (WeakMap.prototype.get, RegExp.prototype.test,
// Promise.prototype.then, JSON.stringify, crypto.subtle.verify) sees what src/ hands to it, including
// the raw INTEL_KEYS binding, and can rewrite what the checks in src/ rely on. The static rules in
// test/binding-check.ts refuse the forms they can see; this makes such a write fail at run time,
// whatever its form. It is still a backstop: the structural fix (INTEL_KEYS in a Worker of its own)
// is an owner decision.
//
// What it does, in workerd only (Node's test runner and loaders patch their own built-ins):
//  1. Every built-in reachable from the global object, and the hidden intrinsics (iterator, generator
//     and typed-array prototypes), is frozen, with its prototype chain and every property value,
//     getter and setter, transitively.
//  2. Each built-in global is made non-writable and non-configurable, so `JSON = …` fails too.
//  3. On a frozen prototype (an object with its own `constructor`), each writable data property
//     becomes an accessor: the getter returns the original value, and the setter defines an own
//     property on the instance and refuses the prototype itself. So ordinary code such as
//     `this.name = 'X'` in an Error subclass, or node:events' `this._events = …`, keeps working
//     (the "override mistake" of frozen prototypes), while the prototype stays as it was.
//
// This file is exempt from the src/ syntax rules (it must use reflection) and is pinned by content
// digest in test/binding-check.ts instead: any change to it is a change to review.

/** Replaces a data property of a frozen prototype by an accessor pair that keeps instance assignment working. */
function tame(proto: object, key: PropertyKey): void {
  const d = Object.getOwnPropertyDescriptor(proto, key);
  if (!d || !('value' in d) || !d.writable || !d.configurable) return;
  const value: unknown = d.value;
  // Method shorthand: these functions have no `prototype` object of their own to tame in turn.
  const pair = {
    get(): unknown {
      return value;
    },
    set(this: unknown, v: unknown): void {
      if (this === proto || (typeof this !== 'object' && typeof this !== 'function') || this === null) {
        throw new TypeError(`Cannot assign to read only property '${String(key)}' of a locked built-in`);
      }
      if (Object.prototype.hasOwnProperty.call(this, key)) (this as Record<PropertyKey, unknown>)[key] = v;
      else Object.defineProperty(this, key, { value: v, writable: true, enumerable: true, configurable: true });
    },
  };
  const { get, set } = pair;
  Object.defineProperty(proto, key, { get, set, enumerable: d.enumerable, configurable: false });
}

/** Freezes each object reachable from the roots through prototypes and own property values, getters and setters. */
function harden(roots: unknown[], skip: Set<unknown>): number {
  const seen = new Set<object>();
  const stack = roots.slice();
  while (stack.length) {
    const o = stack.pop();
    if ((typeof o !== 'object' && typeof o !== 'function') || o === null || seen.has(o) || skip.has(o)) continue;
    seen.add(o);
    // A prototype: tame the overridable members before freezing.
    if (Object.prototype.hasOwnProperty.call(o, 'constructor')) for (const k of Reflect.ownKeys(o)) tame(o, k);
    Object.freeze(o);
    stack.push(Object.getPrototypeOf(o));
    for (const k of Reflect.ownKeys(o)) {
      const d = Object.getOwnPropertyDescriptor(o, k);
      if (!d) continue;
      if ('value' in d) stack.push(d.value);
      else stack.push(d.get, d.set);
    }
  }
  return seen.size;
}

/** Intrinsics no global names: reached only through an instance. */
function hiddenIntrinsics(): unknown[] {
  const of = (v: unknown) => Object.getPrototypeOf(v);
  const out: unknown[] = [
    of([][Symbol.iterator]()),
    of(new Map()[Symbol.iterator]()),
    of(new Set()[Symbol.iterator]()),
    of(''[Symbol.iterator]()),
    of('a'.matchAll(/a/g)),
    of(function* () {}),
    of(async function () {}),
    of(async function* () {}),
    of(Uint8Array),
  ];
  const g = globalThis as Record<string, unknown>;
  if (typeof g.crypto === 'object' && g.crypto !== null) out.push((g.crypto as { subtle?: unknown }).subtle);
  return out;
}

/** Freezes the built-ins and pins the global bindings. Returns how many objects were frozen. */
export function lockdown(): number {
  const g = globalThis as Record<PropertyKey, unknown>;
  const roots: unknown[] = hiddenIntrinsics();
  for (const k of Reflect.ownKeys(g)) {
    const d = Object.getOwnPropertyDescriptor(g, k);
    if (!d) continue;
    // The global object itself stays extensible (workerd and its compat modules may define globals); its
    // built-in bindings are pinned below and their values frozen.
    if ('value' in d && d.value !== g) roots.push(d.value);
    else if (!('value' in d)) roots.push(d.get, d.set);
    if (d.configurable) {
      if ('value' in d) Object.defineProperty(g, k, { value: d.value, writable: false, enumerable: d.enumerable, configurable: false });
      else Object.defineProperty(g, k, { get: d.get, set: d.set, enumerable: d.enumerable, configurable: false });
    }
  }
  // nodejs_compat's `process` is left as it is, with what only it reaches: process.env refuses to be
  // frozen, and node:events defines writable, non-configurable members on EventEmitter.prototype (such as
  // kCapture) that no accessor can replace, so freezing it breaks every emitter workerd's node modules
  // create. No binding passes through `process` or an emitter, and src/ uses neither. Any other refusal
  // throws, so the Worker fails to start.
  return harden(roots, new Set([g.process]));
}

/** workerd identifies itself so; Node's test runner does not run the lockdown. */
const inWorkerd = typeof navigator === 'object' && navigator !== null && navigator.userAgent === 'Cloudflare-Workers';
if (inWorkerd) lockdown();
