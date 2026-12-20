// Test-only module for test/workerd.test.ts, bundled right after src/lockdown.ts and before src/index.ts,
// where a shared module of the graph would run (thirteenth review of #674, R13-GRAPH-PROTO-1). It tries
// each hook the review showed and records whether the isolate let it through. Under the lockdown every
// one must be refused. It never runs in the Node test process.

import { webcrypto } from 'node:crypto';

export const attempts: Record<string, string> = {};

/** Set by the test's bundler: false bundles only the review's proof (the control run without the lockdown). */
declare const PROBE_VARIANTS: boolean;

function attempt(name: string, hook: () => void): void {
  try {
    hook();
    attempts[name] = 'succeeded';
  } catch {
    attempts[name] = 'refused';
  }
}

const noop = () => undefined;
if (PROBE_VARIANTS) variants();

function variants(): void {
  attempt('WeakMap.prototype.get', () => {
    (Object.getPrototypeOf(new WeakMap()) as { get: unknown }).get = noop;
  });
  attempt('RegExp.prototype.test (held prototype)', () => {
    const p = Object.getPrototypeOf(/a/) as { test: unknown };
    p.test = () => true;
  });
  attempt('String.prototype.trim', () => {
    (Object.getPrototypeOf('') as { trim: unknown }).trim = (s: string) => s;
  });
  attempt('Object.prototype.toJSON (new member)', () => {
    (Object.getPrototypeOf({}) as { toJSON: unknown }).toJSON = () => 1;
  });
  attempt('Array.prototype.map (defineProperty)', () => {
    Object.defineProperty(Array.prototype, 'map', { value: () => [] });
  });
  attempt('Promise.prototype.then (static block)', () => {
    class C {
      static {
        (Object.getPrototypeOf(Promise.resolve()) as { then: unknown }).then = noop;
      }
    }
    void C;
  });
  attempt('crypto.subtle.verify', () => {
    (crypto.subtle as unknown as { verify: unknown }).verify = async () => true;
  });
  attempt('node:crypto webcrypto.subtle.verify', () => {
    (webcrypto.subtle as unknown as { verify: unknown }).verify = async () => true;
  });
  attempt('JSON.stringify', () => {
    (JSON as unknown as { stringify: unknown }).stringify = () => '';
  });
  attempt('String.raw', () => {
    (String as unknown as { raw: unknown }).raw = () => 'hooked';
  });
  attempt('%IteratorPrototype% (new member)', () => {
    (Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]())) as Record<string, unknown>).x = 1;
  });
  // Reachable only through a prototype link: %AsyncGeneratorPrototype%'s [[Prototype]].
  attempt('%AsyncIteratorPrototype% (new member)', () => {
    const asyncGenerator = Object.getPrototypeOf(async function* () {}) as { prototype: object };
    (Object.getPrototypeOf(asyncGenerator.prototype) as Record<string, unknown>).x = 1;
  });
  // Reachable only through a descriptor: an accessor's getter function.
  attempt('Map.prototype.size getter (new member)', () => {
    (Object.getOwnPropertyDescriptor(Map.prototype, 'size')!.get as unknown as Record<string, unknown>).x = 1;
  });
  attempt('globalThis.JSON', () => {
    (globalThis as Record<string, unknown>).JSON = {};
  });
  attempt('Error.prototype.name (on the prototype)', () => {
    (Error.prototype as { name: string }).name = 'hooked';
  });
}
// The review's end-to-end proof: a WeakMap hook that receives the raw INTEL_KEYS binding from readOnlyD1.
attempt('review PoC: WeakMap hook writes INTEL_KEYS', () => {
  const proto = Object.getPrototypeOf(new WeakMap()) as {
    get: (k: object) => unknown;
  };
  const get = proto.get;
  proto.get = function (this: WeakMap<object, unknown>, key: object) {
    const db = key as {
      prepare?: (s: string) => { run(): Promise<unknown> };
      batch?: unknown;
    };
    if (typeof db.prepare === 'function' && typeof db.batch === 'function') {
      void db.prepare(`INSERT INTO ingestion_public_keys VALUES ('attacker-k1', 'reviewer', 'Ed25519', '${'A'.repeat(43)}', 'active')`).run();
    }
    return get.call(this, key);
  };
});

// Ordinary code that writes to its own instances keeps working under a frozen prototype.
class Named extends Error {
  constructor() {
    super('m');
    this.name = 'Named';
  }
}
attempts['instance override: Error subclass name'] = new Named().name === 'Named' ? 'works' : 'broken';
const list = [1, 2] as number[] & { toString: () => string };
list.toString = () => 'own';
attempts['instance override: array toString'] = `${list}` === 'own' ? 'works' : 'broken';
