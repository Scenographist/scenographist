/**
 * A display proof (#568): how one set of scene-linear masters looked through
 * one display transform. The record names both by digest, and is kept beside
 * the masters, never in the take, the plan or the sequence manifest. Changing
 * the transform therefore makes the proof out of date and nothing else.
 *
 * It is a software result. It says nothing about a calibrated screen, and
 * nothing about measured light.
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from './canonical';
import { COLOR_CONFIG, toDisplay } from './color';
import { readExr } from './exr';
import { ShotError } from './shot';

const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');
export const PROOF_FORMAT = 'scenographist.display-proof/v1' as const;
/** The renderer's one display and view, seen some stops brighter or darker. 0 is the view the masters are normally reviewed in. */
export interface DisplayTransform { display: typeof COLOR_CONFIG.display; view: typeof COLOR_CONFIG.view; curve: typeof COLOR_CONFIG.transform; exposureStops: number }
export function displayTransform(exposureStops = 0): DisplayTransform {
  if (!Number.isFinite(exposureStops) || Math.abs(exposureStops) > 10) throw new RangeError('Exposure must be from -10 to 10 stops');
  // -0 and 0 are one transform.
  return { display: COLOR_CONFIG.display, view: COLOR_CONFIG.view, curve: COLOR_CONFIG.transform, exposureStops: exposureStops + 0 };
}
export const transformDigest = (t: DisplayTransform) => sha(canonicalJson(t));

export interface Master { index: number; exr: Uint8Array }
export interface DisplayProof {
  format: typeof PROOF_FORMAT;
  evidence: 'cpu-fixture';
  takeDigest: string;
  working: typeof COLOR_CONFIG.working;
  transform: DisplayTransform;
  transformDigest: string;
  /** For each frame, the digest of the master read and of the 8-bit RGB shown. */
  frames: { index: number; masterSha256: string; displaySha256: string }[];
}

/** Applies the transform once to every master. The masters are read, never written. */
export function proofFrames(masters: readonly Master[], t: DisplayTransform) {
  const gain = 2 ** t.exposureStops;
  return masters.map(({ index, exr }) => {
    const { linear, width, height } = readExr(exr);
    return { index, width, height, rgb: toDisplay(gain === 1 ? linear : linear.map(v => v * gain), width, height) };
  });
}
export function makeProof(takeDigest: string, masters: readonly Master[], t: DisplayTransform): DisplayProof {
  if (!masters.length || masters.some((m, i) => i > 0 && m.index <= masters[i - 1].index)) throw new ShotError('A display proof needs its masters in frame order, each once');
  const shown = proofFrames(masters, t);
  return {
    format: PROOF_FORMAT, evidence: 'cpu-fixture', takeDigest, working: COLOR_CONFIG.working, transform: t, transformDigest: transformDigest(t),
    frames: masters.map((m, i) => ({ index: m.index, masterSha256: sha(m.exr), displaySha256: sha(shown[i].rgb) })),
  };
}

/** Why a proof does not show these masters through this transform. Empty while it does. */
export function proofProblems(proof: DisplayProof, takeDigest: string, masters: readonly Master[], t: DisplayTransform): string[] {
  if (transformDigest(proof.transform) !== proof.transformDigest) return ['the proof does not match its own record'];
  const problems: string[] = [];
  if (proof.transformDigest !== transformDigest(t)) problems.push('the display transform has changed');
  if (proof.takeDigest !== takeDigest) problems.push('it shows another take');
  const now = new Map(masters.map(m => [m.index, m]));
  for (const f of proof.frames) {
    const m = now.get(f.index);
    if (!m) problems.push(`frame ${f.index} is missing`);
    else if (sha(m.exr) !== f.masterSha256) problems.push(`frame ${f.index} has changed`);
    now.delete(f.index);
  }
  for (const index of Array.from(now.keys())) problems.push(`frame ${index} is not in the proof`);
  // The image is worked out again, so a record that names the right inputs and the wrong picture is found too.
  if (!problems.length) proofFrames(masters, t).forEach((shown, i) => { if (sha(shown.rgb) !== proof.frames[i].displaySha256) problems.push(`frame ${shown.index} does not look like this`); });
  return problems;
}
