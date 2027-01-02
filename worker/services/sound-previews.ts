/**
 * The small copy of a sound that browsers play, with its measured level and
 * waveform (#1209). It is made from the stored WAV, so it can always be made
 * again, and it goes when the WAV goes. The WAV stays the master.
 */
import type { Env } from "../env";
import { notFound } from "../lib/errors";
import { loopJoinOf, loudnessOf, peakSummaryOf, truePeakOf } from "../../shared/sound/loudness";
import { WAVE_PARTS, packWave, stemMeasuresSchema, type StemMeasures } from "../../shared/sound/project-stems";
import { PROXY_TYPE, proxyOf } from "../../shared/sound/proxy";
import { readWavInfo, wavSource } from "../../shared/sound/wav";
import { projectFilePrefix, soundPreviewKey, soundPreviewPrefix } from "./projectFiles";

const round = (v: number) => Math.round(v * 100) / 100;

/** What was measured when the copy was made, or null when there is none yet or it cannot be read. */
export function measuresOf(object: Pick<R2Object, "customMetadata">): StemMeasures | null {
  try { return stemMeasuresSchema.parse(JSON.parse(object.customMetadata?.measures ?? "")); } catch { return null; }
}

/** The measured level and waveform of every sound of a project, by digest. */
export async function projectMeasures(env: Env, userId: string, projectId: string): Promise<Map<string, StemMeasures>> {
  const found = new Map<string, StemMeasures>(), prefix = soundPreviewPrefix(userId, projectId);
  let cursor: string | undefined;
  do {
    const page = await env.BUCKET.list({ prefix, cursor, include: ["customMetadata"] });
    for (const o of page.objects) { const m = measuresOf(o); if (m) found.set(o.key.slice(prefix.length), m); }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return found;
}

/**
 * The storage key of a sound's copy, made first when it is not there. The
 * caller has decided that the sound may be read. Two at once make the same file.
 */
export async function soundPreview(env: Env, userId: string, projectId: string, sha256: string): Promise<string> {
  const key = soundPreviewKey(userId, projectId, sha256), master = projectFilePrefix(userId, projectId) + sha256;
  if (await env.BUCKET.head(key)) return key;
  const stored = await env.BUCKET.get(master);
  if (!stored) throw notFound("Sound not found");
  const bytes = new Uint8Array(await stored.arrayBuffer()), info = readWavInfo(bytes);
  if ("problem" in info) throw notFound("Sound not found");
  const source = wavSource(bytes, info), copy = proxyOf(source), lufs = loudnessOf(source), peak = truePeakOf(source);
  const measures: StemMeasures = {
    integratedLufs: lufs === null ? null : round(lufs), truePeakDbtp: Number.isFinite(peak) ? round(peak) : null,
    loops: loopJoinOf(source).ok, wave: packWave(peakSummaryOf(source, WAVE_PARTS)),
  };
  await env.BUCKET.put(key, copy, {
    httpMetadata: { contentType: PROXY_TYPE, cacheControl: "private, no-store" },
    customMetadata: { of: sha256, measures: JSON.stringify(measures) },
  });
  // Deleted while the copy was being made.
  if (!(await env.BUCKET.head(master))) {
    await env.BUCKET.delete(key);
    throw notFound("Sound not found");
  }
  return key;
}
