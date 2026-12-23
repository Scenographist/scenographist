/**
 * Synthetic offer for the dry run. Currency XTS is the ISO-4217 code reserved
 * for testing: none of these figures is a real price, quota or region. The
 * operator replaces the whole record with one read from dated official pages.
 */
import type { Offer } from '../offer';

export const syntheticOffer = (): Offer => ({
  label: 'synthetic-l-class-1gpu',
  provider: 'synthetic-provider',
  machine: 'synthetic-1gpu-4vcpu',
  gpu: { model: 'Synthetic GPU', count: 1, memoryBytes: 24 * 1024 ** 3 },
  vcpus: 4,
  memoryBytes: 16 * 1024 ** 3,
  region: 'synthetic-region-1',
  quota: { gpus: 1, checkedAt: '2026-12-11T00:00:00Z' },
  disk: { bootGb: 50, scratchGb: 20, scratchKind: 'separate-volume' },
  billing: { granularitySeconds: 1, minimumSeconds: 60 },
  tariff: {
    currency: 'XTS',
    computeMicrosPerHour: 1_000_000,
    diskMicrosPerGbMonth: 100_000,
    diskMonthSeconds: 2_592_000,
    egressMicrosPerGb: 100_000,
    ingressMicrosPerGb: 0,
    transferGbBytes: 1_000_000_000,
    source: { url: 'fixture:synthetic', retrievedAt: '2026-12-11T00:00:00Z' },
  },
  coldStart: { seconds: 180, basis: 'estimate' },
});
