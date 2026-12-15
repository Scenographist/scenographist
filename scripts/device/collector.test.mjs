// node --test scripts/device/*.test.mjs
// The collector's arithmetic on known inputs: transfer totals on a synthetic waterfall, cache hits kept
// apart from network bytes, and frame-time percentiles on short samples. It loads the real collector.js
// into a bare context; nothing here touches the app or a network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function loadCollector() {
  const node = () => ({ style: {}, setAttribute() {}, appendChild() {}, remove() {}, select() {}, focus() {} });
  const store = new Map();
  const window = {
    performance: { now: () => 0, getEntriesByType: () => [] },
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) },
    navigator: { userAgent: 'node' }, document: { querySelector: () => null, createElement: node, head: node(), body: node(), documentElement: node() },
    console: { log() {} }, URL, setTimeout, clearTimeout, setInterval, clearInterval, isSecureContext: true,
  };
  window.window = window;
  vm.runInNewContext(readFileSync(new URL('./collector.js', import.meta.url), 'utf8'), window);
  return window.SGDevice.internals;
}
const internals = loadCollector();
const { q, round } = internals;
test('bounded software sampling retains the fixed minimum window and gathers sufficient actual frames',()=>{
  const bound=internals.orbitBounds(5,24,60);
  assert.equal(internals.moreOrbitSamples(bound,4999,100),true);
  assert.equal(internals.moreOrbitSamples(bound,5000,19),true);
  assert.equal(internals.moreOrbitSamples(bound,9000,24),false);
  assert.equal(internals.moreOrbitSamples(bound,60000,19),false,'upper bound does not fabricate extra samples');
  const original=internals.orbitBounds(10);assert.equal(internals.moreOrbitSamples(original,10000,5),false,'default physical fixed-window protocol unchanged');
  for(const args of [[5,24,4],[5,-1,60],[5,24,121],[Infinity,24,60]])assert.throws(()=>internals.orbitBounds(...args));
});
// Objects from the collector's context have that context's prototypes: compare them as plain JSON.
const resourceTiming = (...a) => JSON.parse(JSON.stringify(internals.resourceTiming(...a)));
const origin = 'http://127.0.0.1:4190';
const entry = (path, initiatorType, transferSize, encodedBodySize, responseEnd, deliveryType) => ({ name: origin + path, initiatorType, transferSize, encodedBodySize, responseEnd, deliveryType });
const frame = (navigation, resources) => ({ performance: { getEntriesByType: (t) => (t === 'navigation' ? navigation : t === 'resource' ? resources : []) } });

// A cold-then-settled waterfall with every served-from case, in bytes and ms.
const waterfall = frame(
  [entry('/studio/s1', 'navigation', 1_300, 1_000, 40)],
  [
    entry('/assets/index.js', 'script', 300_000, 299_700, 120), // network: a body crossed the wire
    entry('/assets/index.css', 'link', 310, 0, 130), // revalidated: a 304, headers only
    entry('/fonts/mono.ttf', 'css', 0, 90_000, 140), // cache: a disk-cache hit, no bytes
    entry('/api/scenes/s1', 'fetch', 25_000, 24_700, 300),
    entry('/api/assets/large.glb', 'fetch', 17_657_700, 17_657_396, 2_400), // after first editable
    entry('/favicon.png', 'img', 0, 0, 150), // nothing exposed: unknown, never assumed cached
    entry('/assets/viewport.js', 'script', 0, 400_000, 160, 'cache'),
  ],
);

test('transfer totals on a known waterfall add every exposed byte once', () => {
  const all = resourceTiming(waterfall);
  assert.equal(all.totalTransferBytes, 1_300 + 300_000 + 310 + 25_000 + 17_657_700);
  assert.equal(all.transferSizeExposed, true);
  assert.deepEqual(all.byCategory.asset, { requests: 1, transferBytes: 17_657_700, cache: 0, revalidated: 0, network: 1, unknown: 0 });
  // Cut at first editable (ms from the frame's navigation start): the GLB, still downloading, is not counted.
  const early = resourceTiming(waterfall, 1_000);
  assert.equal(early.totalTransferBytes, 1_300 + 300_000 + 310 + 25_000);
  assert.equal(early.byCategory.asset, undefined);
});

test('cache hits carry no network bytes; a 304 is a revalidation, not a hit; unexposed sizes stay unknown', () => {
  const { byCategory: c } = resourceTiming(waterfall);
  assert.deepEqual(c.js, { requests: 2, transferBytes: 300_000, cache: 1, revalidated: 0, network: 1, unknown: 0 });
  assert.deepEqual(c.css, { requests: 1, transferBytes: 310, cache: 0, revalidated: 1, network: 0, unknown: 0 });
  assert.deepEqual(c.font, { requests: 1, transferBytes: 0, cache: 1, revalidated: 0, network: 0, unknown: 0 });
  assert.deepEqual(c.image, { requests: 1, transferBytes: 0, cache: 0, revalidated: 0, network: 0, unknown: 1 });
  // Safari may expose no transfer sizes at all: the total is then 0 with the flag false, never a measurement.
  const hidden = resourceTiming(frame([], [entry('/assets/index.js', 'script', 0, 0, 100)]));
  assert.deepEqual([hidden.totalTransferBytes, hidden.transferSizeExposed, hidden.byCategory.js.unknown], [0, false, 1]);
});

test('frame-time percentiles: known intervals in ms, and short samples report the slowest frame as p95', () => {
  const sixty = Array.from({ length: 600 }, () => 1000 / 60).concat([50, 100]).sort((a, b) => a - b);
  assert.equal(round(q(sixty, 0.5)), 16.7);
  assert.equal(round(q(sixty, 0.95)), 16.7);
  assert.equal(q(sixty, 1), 100);
  // Nearest rank, floor(p × n): with fewer than 20 frames p95 is the maximum.
  const five = [16, 17, 18, 33, 120];
  assert.deepEqual([q(five, 0.5), q(five, 0.95)], [18, 120]);
  assert.deepEqual([q([40], 0.5), q([40], 0.95)], [40, 40]);
  assert.equal(q([], 0.5), null);
  assert.equal(round(null), null);
});
