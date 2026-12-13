/**
 * Sound evidence for S12's Q1 receipt (#150, #404). The record has the
 * fields of #404's `EvidenceRecord` for the `sound` target; it is declared
 * here structurally because #404 is not on main yet, and must be replaced by
 * an import once it lands. It never claims a receiver pass: a fixture or mock
 * run says so in `source.kind`, and listener observations are kept apart from
 * measured checks.
 */
import type { SoundExchange } from "./exchange";

export type SoundEvidenceSource = {
  kind: "receiver" | "parser" | "mock" | "fixture";
  name: string;
  version: string;
};
export interface SoundCheck {
  name: string;
  expected: string;
  observed: string | null;
  tolerance?: string;
  pass: boolean;
}
export interface SoundEvidenceRecord {
  target: "sound";
  takeId: string;
  takeDigest: string;
  build: { release: string; worldRevision: number };
  source: SoundEvidenceSource;
  identities: { emitters: string[]; cues: string[] };
  checks: SoundCheck[];
  knownLosses: string[];
}

/** What a person reported hearing. Never a check, never a pass. */
export interface ListeningObservation {
  kind: "listener-observation";
  takeId: string;
  takeDigest: string;
  monitor: string;
  note: string;
}

export interface RevisionRef {
  takeId: string;
  takeDigest: string;
  worldRevision: number;
}

/** The first field on which two evidence sources disagree, in a fixed order; null when they agree. */
export function firstRevisionMismatch(
  calibration: RevisionRef,
  timeline: RevisionRef,
): string | null {
  for (const k of ["takeId", "takeDigest", "worldRevision"] as const)
    if (calibration[k] !== timeline[k])
      return `${k}: calibration ${calibration[k]}, timeline ${timeline[k]}`;
  return null;
}

const vec = (p: { x: number; y: number; z: number }) =>
  `[${p.x},${p.y},${p.z}]`;

/**
 * Builds the sound record from a frozen exchange and what a run observed:
 * onset samples per cue at the output rate, emitter positions, and the
 * playback position the silent path reported beside the audible one.
 */
export function soundEvidence(input: {
  exchange: SoundExchange;
  release: string;
  source: SoundEvidenceSource;
  sampleRate: number;
  expectedOnsets: Record<string, number>;
  observedOnsets: Record<string, number | null>;
  observedPositions?: Record<
    string,
    { x: number; y: number; z: number } | null
  >;
  /** Positions in samples at the same clock readings, audible then silent. */
  silentFallback?: { audible: number[]; silent: number[] };
}): SoundEvidenceRecord {
  const { exchange: m } = input;
  const checks: SoundCheck[] = [];
  for (const cueId of Object.keys(input.expectedOnsets).sort()) {
    const expected = input.expectedOnsets[cueId];
    const observed = input.observedOnsets[cueId] ?? null;
    checks.push({
      name: `onset sample ${cueId} @ ${input.sampleRate} Hz`,
      expected: String(expected),
      observed: observed === null ? null : String(observed),
      tolerance: "0 samples",
      pass: observed === expected,
    });
  }
  for (const e of m.emitters) {
    if (!e.position_m || !input.observedPositions) continue;
    const o = input.observedPositions[e.id] ?? null;
    const pass =
      !!o &&
      Math.hypot(
        o.x - e.position_m.x,
        o.y - e.position_m.y,
        o.z - e.position_m.z,
      ) <= 0.01;
    checks.push({
      name: `${e.id} position`,
      expected: vec(e.position_m),
      observed: o ? vec(o) : null,
      tolerance: "0.01 m",
      pass,
    });
  }
  if (input.silentFallback) {
    const { audible, silent } = input.silentFallback;
    const same =
      audible.length === silent.length &&
      audible.every((a, i) => a === silent[i]);
    checks.push({
      name: "silent fallback position",
      expected: audible.join(","),
      observed: silent.join(","),
      tolerance: "0 samples",
      pass: same,
    });
  }
  return {
    target: "sound",
    takeId: m.take.takeId,
    takeDigest: m.take.digest,
    build: { release: input.release, worldRevision: m.take.sceneRevision },
    source: input.source,
    identities: {
      emitters: m.emitters.map((e) => e.id).sort(),
      cues: m.cues.map((c) => c.id).sort(),
    },
    checks,
    knownLosses: [
      "Room acoustics are unmeasured; no reverberation is modelled.",
      "Headphone monitoring uses a generic HRTF that has not been checked against a listener.",
    ],
  };
}
