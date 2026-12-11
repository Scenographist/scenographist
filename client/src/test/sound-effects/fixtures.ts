/**
 * Local stand-ins for the #393 ports (S11 approvals, S06 capacity and jobs,
 * S12 quote). Synthetic values only: no model, no node, no price is real.
 */
import type {
  EffectsPorts,
  EffectRecipe,
  ModelRecord,
  ProvenanceRecord,
  Capacity,
} from "@shared/sound-effects/request";
import type { QuotePort, QuoteResult } from "@shared/sound-effects/quote-retry";

export const MODEL: ModelRecord = {
  modelId: "fixture-sfx-model",
  buildId: "fixture-build-1",
  weightsSha256: "1".repeat(64),
  approvalId: "fixture-approval",
  capabilities: {
    kinds: ["ambience_loop", "one_shot"],
    channelLayouts: ["mono", "stereo"],
    sampleRates: [48000],
    maxSeconds: 60,
  },
};
export const PROVENANCE: ProvenanceRecord = {
  recordId: "fixture-provenance",
  approvalId: "fixture-approval",
  datasetSha256: "2".repeat(64),
  approvedAt: "2026-12-11",
};

export function ports(
  over: Partial<{
    enabled: boolean;
    model: ModelRecord | null;
    provenance: ProvenanceRecord | null;
    capacity: Capacity;
  }> = {},
) {
  const calls: string[] = [];
  const p: EffectsPorts = {
    enabled: over.enabled ?? true,
    async approvedModel() {
      calls.push("model");
      return "model" in over ? over.model! : MODEL;
    },
    async approvedProvenance() {
      calls.push("provenance");
      return "provenance" in over ? over.provenance! : PROVENANCE;
    },
    async ownedCapacity() {
      calls.push("capacity");
      return over.capacity ?? { state: "available", nodeIds: ["node-owned-a"] };
    },
  };
  return { ports: p, calls };
}

export function quotes(
  result: QuoteResult = {
    state: "quoted",
    quoteId: "q-1",
    catalogueVersion: 3,
    credits: 12,
    gpuSecondsEstimate: 40,
    expiresAt: "2026-12-11T12:00:00Z",
  },
) {
  const calls: string[] = [];
  const port: QuotePort = {
    async quote() {
      calls.push("quote");
      return result;
    },
  };
  return { port, calls };
}

export const AMBIENCE: EffectRecipe = {
  kind: "ambience_loop",
  description: "light rain on canvas",
  sampleRate: 48000,
  durationFrames: 48000 * 4,
  channelLayout: "stereo",
  seed: 1234,
  alignTick: null,
};
export const ONE_SHOT: EffectRecipe = {
  kind: "one_shot",
  description: "door latch click",
  sampleRate: 48000,
  durationFrames: 4800,
  channelLayout: "mono",
  seed: 99,
  alignTick: 240000,
};
export const TICKS_PER_SECOND = 240000;
