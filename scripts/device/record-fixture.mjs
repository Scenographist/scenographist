// A complete device record for the tests in this folder. Synthetic: it describes no real
// device and is never evidence.
import { ANNOUNCEMENTS, PINNED, REPEATS, SCHEMA, STEPS, UNITS } from './evidence.mjs';

export const PHONE = { userAgent: 'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/150.0 Mobile Safari/537.36', secureContext: true, timeZone: 'Europe/London', utcOffsetMinutes: 0, renderer: 'Adreno (TM) 740', vendor: 'Qualcomm' };
let clock = Date.parse('2026-12-10T09:00:00Z');
export const stamp = () => new Date((clock += 60_000)).toISOString();

export const sample = (label, load, n, extra = {}) => ({
  kind: 'measurement', collector: 'scenographist.device-collector/1', recordedAt: stamp(), environment: { ...PHONE },
  label, route: `/studio/scene-${label}`, load, sample: n, ok: true,
  firstEditable: { ms: 900, method: 'scene-response+canvas' }, contentVisibleMs: label === 'large asset' ? 5000 : null,
  orbit: { frames: 500, p50Ms: 16.7, p95Ms: 33.4, maxMs: 50, over50Ms: 0, performed: true },
  inputDelay: { supported: false }, peakJsHeapBytes: null, resourceTimingSettled: { totalTransferBytes: 0, transferSizeExposed: false, byCategory: {} }, ...extra,
});
export function physical() {
  const collected = [], wire = [];
  for (const [label, route] of [['venue', 'venue'], ['large asset', 'largeAsset']])
    for (const load of ['cold', 'warm']) for (let n = 1; n <= REPEATS[load]; n++) { collected.push(sample(label, load, n)); wire.push({ route, load, sample: n, downBytes: 1000, source: 'lan-proxy' }); }
  for (const s of [60, 600]) collected.push({ kind: 'background', collector: 'scenographist.device-collector/1', recordedAt: stamp(), environment: { ...PHONE }, route: '/studio/x', hiddenForMs: s * 1000, manual: { outcome: 'notice', editKept: true, selectionKept: true } });
  return {
    schema: SCHEMA, recordedAt: '2026-12-10T09:00:00Z', operatorRole: 'owner',
    build: { commit: '8e5c8cb4bac45895cbf7912005c1ba9f714bb662', originKind: 'local-adb', secureContext: true },
    fixture: { venueSha256: PINNED.venueSha256, largeAssetSha256: PINNED.largeAssetSha256 },
    device: { class: 'phone', physical: true, model: 'Example phone', os: 'Android', osVersion: '16', browser: 'Chrome', browserVersion: '150' },
    units: { ...UNITS }, clock: { timeZone: 'Europe/London', utcOffsetMinutes: 0, deviceClockOffsetSeconds: null },
    permissions: [
      { name: 'camera', prompt: 'shown', afterDeny: 'notice with a retry button', afterAllow: 'camera preview opened' },
      { name: 'microphone', prompt: 'shown', afterDeny: 'typed brief only', afterAllow: 'recording started' },
    ],
    assistiveTechnology: { name: 'TalkBack', version: '16', approvedForRecording: true },
    collected, wire, memory: [],
    briefToReview: STEPS.map((_, i) => ({ step: i + 1, status: 'done' })),
    announcements: ANNOUNCEMENTS.map((a) => ({ id: a.id, expected: a.expected, heard: a.expected, match: 'exact' })),
    blocked: [],
  };
}
