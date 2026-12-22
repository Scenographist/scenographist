import { z } from "zod";
import { canonicalJson, sha256Hex } from "./take-publication";
import { frameRateProblem } from "../playback/ticks";
import { frameToTick48 } from "../playback/score48";
import { readWavInfo } from "../sound/wav";

const sha = z.string().regex(/^[0-9a-f]{64}$/);
const id = z.string().min(1).max(100);
const whole = z.number().int().min(0).max(1_000_000_000);
export const editorialRate = z.object({ num: whole.positive(), den: whole.positive() }).strict().superRefine((r, ctx) => {
  const problem = frameRateProblem(r);
  if (problem || r.num / r.den < 1 || r.num / r.den > 240) ctx.addIssue({ code: "custom", message: problem ?? "Rate outside 1–240 fps" });
});
type Rate = z.infer<typeof editorialRate>;
const idPath = z.string().max(200).regex(/^[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/);
const audioPath = z.string().max(220).regex(/^[a-z0-9_-]+(?:\/[a-z0-9_-]+)*\.wav$/);
const source = z.object({
  directory: idPath, extension: z.enum(["ppm", "png", "exr"]), kind: z.enum(["review_proxy", "scene_linear"]),
  rate: editorialRate, first: whole, count: whole.positive(),
}).strict().refine(s => (s.kind === "scene_linear") === (s.extension === "exr"), "EXR requires explicit scene-linear status");
const clip = z.object({
  shotId: id, label: z.string().min(1).max(200), cut: z.object({ first: whole, count: whole.positive() }).strict(),
  handles: z.object({ before: whole.max(1000), after: whole.max(1000) }).strict(), picture: source,
  rateDecision: z.enum(["keep_duration", "keep_frame_count"]).optional(),
  audio: z.object({ path: audioPath, startSample: whole, offsetSamples: z.number().int().min(-1_000_000).max(1_000_000) }).strict().optional(),
  effects: z.array(z.string().max(100)).max(20).default([]),
}).strict();
export const editorialPlan = z.object({
  format: z.literal("scenographist.editorial/1"), takeId: id, revision: whole, takeDigest: sha, rate: editorialRate,
  clips: z.array(clip).min(1).max(200),
  inventory: z.array(z.object({ path: z.string().max(240).regex(/^[a-z0-9_-]+(?:\/[a-z0-9_-]+)*\.(ppm|exr|png|wav)$/), bytes: whole.positive(), sha256: sha }).strict()).min(1).max(20000),
}).strict();
export type EditorialPlan = z.input<typeof editorialPlan>;
const SAMPLE_RATE = 48_000;
const fps = (r: Rate) => r.num / r.den;
const durationIn = (frames: number, source: Rate, target: Rate) => {
  const n = BigInt(frames) * BigInt(source.den) * BigInt(target.num), d = BigInt(source.num) * BigInt(target.den);
  if (n % d !== BigInt(0)) throw new Error("Keep duration would place the cut between destination frames");
  return Number(n / d);
};
const time = (value: number, rate: number) => ({ OTIO_SCHEMA: "RationalTime.1", value, rate });
const range = (start: number, frames: number, rate: number) => ({ OTIO_SCHEMA: "TimeRange.1", start_time: time(start, rate), duration: time(frames, rate) });
const item = (name: string) => ({ name, metadata: {}, enabled: true, effects: [], markers: [], color: null });
const reference = (schema: string, available_range: ReturnType<typeof range>) =>
  ({ OTIO_SCHEMA: schema, metadata: {}, name: "", available_range, available_image_bounds: null });
const track = (kind: "Video" | "Audio", children: unknown[]) => ({
  OTIO_SCHEMA: "Track.1", ...item(kind), kind, source_range: null, children,
});
const otioClip = (name: string, metadata: object, source_range: ReturnType<typeof range>, ref: object) =>
  ({ OTIO_SCHEMA: "Clip.2", ...item(name), metadata, source_range, media_references: { DEFAULT_MEDIA: ref }, active_media_reference_key: "DEFAULT_MEDIA" });

export async function buildEditorial(raw: unknown, expectedPlanDigest: string, files: ReadonlyMap<string, Uint8Array>) {
  const plan = editorialPlan.parse(raw);
  const planDigest = await sha256Hex(canonicalJson(plan));
  if (planDigest !== sha.parse(expectedPlanDigest)) throw new Error("Editorial plan digest mismatch");
  if (new Set(plan.clips.map(c => c.shotId)).size !== plan.clips.length) throw new Error("Duplicate editorial shot ID");
  const inventory = new Map(plan.inventory.map(f => [f.path, f]));
  if (inventory.size !== plan.inventory.length || plan.inventory.reduce((n, f) => n + f.bytes, 0) > 256 * 1024 * 1024) {
    throw new Error("Ambiguous or oversized editorial inventory");
  }
  const picture = [], sound = [], frames = [];
  const used = new Set<string>(), audioInfo = new Map<string, number>();
  let timeline = 0;
  for (const c of plan.clips) {
    if (c.effects.length) throw new Error(`${c.shotId}: unsupported effect or retime (${c.effects.join(", ")})`);
    const sourceFps = fps(c.picture.rate);
    const sameRate = c.picture.rate.num * plan.rate.den === plan.rate.num * c.picture.rate.den;
    if (!sameRate && !c.rateDecision) throw new Error(`${c.shotId}: choose Keep duration or Keep frame count`);
    if (!sameRate && c.rateDecision === "keep_frame_count") throw new Error(`${c.shotId}: Keep frame count requires an unsupported speed change`);
    const count = durationIn(c.cut.count, c.picture.rate, plan.rate);
    if (count > 20000 || timeline + count > 1_000_000_000) throw new Error(`${c.shotId}: editorial frame budget exceeded`);
    const first = c.cut.first - c.handles.before, end = c.cut.first + c.cut.count + c.handles.after;
    if (end - first > 20000) throw new Error(`${c.shotId}: requested picture range exceeds the frame budget`);
    if (first < c.picture.first || end > c.picture.first + c.picture.count) {
      const missing = first < c.picture.first ? first : c.picture.first + c.picture.count;
      throw new Error(`${c.shotId}: requested frame ${missing} is outside the declared available range`);
    }
    // Start from the requested span. Clamping to what was delivered loses required handles.
    for (let i = first; i < end; i++) {
      const path = `${c.picture.directory}/frame-${String(i).padStart(6, "0")}.${c.picture.extension}`;
      if (!inventory.has(path) || !files.has(path)) throw new Error(`${c.shotId}: missing required frame ${i}`);
      used.add(path);
    }
    const startSample = frameToTick48(timeline, plan.rate), endSample = frameToTick48(timeline + count, plan.rate);
    const metadata = { shotId: c.shotId, sourceRate: c.picture.rate, cut: c.cut, handles: c.handles,
      frameLabels: "integer_source_frames", pictureKind: c.picture.kind, rateDecision: c.rateDecision ?? null,
      firstTimelineFrame: timeline, timelineFrames: count, firstTimelineSample: startSample };
    picture.push(otioClip(c.label, metadata, range(c.cut.first, c.cut.count, sourceFps), {
      ...reference("ImageSequenceReference.1", range(c.picture.first, c.picture.count, sourceFps)),
      target_url_base: c.picture.directory + "/", name_prefix: "frame-", name_suffix: "." + c.picture.extension,
      start_frame: c.picture.first, frame_step: 1, rate: sourceFps, frame_zero_padding: 6, missing_frame_policy: "error",
    }));
    if (c.audio) {
      const pcm = files.get(c.audio.path);
      if (!pcm || !inventory.has(c.audio.path)) throw new Error(`${c.shotId}: missing linked WAV`);
      if (!audioInfo.has(c.audio.path)) {
        const info = readWavInfo(pcm);
        if ("problem" in info || info.sampleRate !== SAMPLE_RATE || info.encoding !== "pcm-int") throw new Error(`${c.shotId}: WAV must be integer PCM at 48000 Hz`);
        audioInfo.set(c.audio.path, info.frames);
      }
      const audioStart = c.audio.startSample + c.audio.offsetSamples, audioCount = endSample - startSample;
      const available = audioInfo.get(c.audio.path)!;
      if (audioStart < 0 || audioStart + audioCount > available) throw new Error(`${c.shotId}: linked audio range exceeds WAV samples`);
      used.add(c.audio.path);
      sound.push(otioClip(c.label + " sound", { shotId: c.shotId, sourceSampleOffset: c.audio.offsetSamples,
        firstTimelineSample: startSample, sampleCount: audioCount }, range(audioStart, audioCount, SAMPLE_RATE),
        { ...reference("ExternalReference.1", range(0, available, SAMPLE_RATE)), target_url: c.audio.path }));
    } else {
      sound.push({ OTIO_SCHEMA: "Gap.1", ...item("No linked sound"), source_range: range(0, endSample - startSample, SAMPLE_RATE) });
    }
    frames.push(metadata);
    timeline += count;
  }
  if (files.size !== inventory.size || used.size !== inventory.size) throw new Error("Unexpected editorial inventory entries");
  for (const path of Array.from(used)) {
    const file = inventory.get(path)!, bytes = files.get(path)!;
    if (file.bytes !== bytes.byteLength || await sha256Hex(bytes) !== file.sha256) throw new Error(`Editorial media differs from approved bytes: ${path}`);
  }
  return {
    timeline: {
      OTIO_SCHEMA: "Timeline.1", name: plan.takeId, global_start_time: time(0, fps(plan.rate)),
      metadata: { format: plan.format, rate: plan.rate, takeId: plan.takeId, revision: plan.revision, takeDigest: plan.takeDigest,
        planDigest, durationFrames: timeline, capability: "straight cuts and linked PCM audio", displayTimecode: "not authored" },
      tracks: { OTIO_SCHEMA: "Stack.1", ...item("Tracks"), source_range: null,
        children: [track("Video", picture), ...(plan.clips.some(c => c.audio) ? [track("Audio", sound)] : [])] },
    },
    receipt: { planDigest, revision: plan.revision, rate: plan.rate, durationFrames: timeline, frames },
  };
}
