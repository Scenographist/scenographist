import { unzipSync, zipSync } from "fflate";
import { z } from "zod";
import { csv } from "../lens/experience/packs";
import { scoreSchema } from "../playback/score";
import { SCORE48_TICKS_PER_SECOND, score48Schema } from "../playback/score48";
import { canonicalJson, sha256Hex as sha256 } from "../export/take-publication";
import { TICKS_PER_SECOND } from "../playback/ticks";
import { readSoundExchange, soundExchangeSchema, type SoundExchange } from "./exchange";
import { tickToFrame, tickToSample } from "./timing";
import { CHANNEL_ORDER, readWavInfo } from "./wav";
import { ROOM_ACOUSTICS } from "./listener";

export const OFFLINE_AV = "scenographist.offline-av/1";
const RATE = 48000;
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_STEMS = 32;
const MAX_FILES = 64;
const encoder = new TextEncoder(), decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const natural = z.number().int().nonnegative().safe();
const identity = z.string().min(1).max(250);
const language = z.string().regex(/^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/);
const scoreType = z.union([scoreSchema, score48Schema]);
const occurrenceSchema = z.object({
  id: identity, cueId: identity, pass: natural, projectTick: natural, outputSample: natural,
  state: z.enum(["fired", "held", "skipped"]), essential: z.boolean(),
}).strict();
const captionSchema = z.object({
  occurrenceId: identity, language, endSample: natural, text: z.string().trim().min(1).max(4000),
}).strict();
const takeSchema = soundExchangeSchema.shape.take;
const pictureType = z.enum(["video/mp4", "video/webm"]);
const fileName = /^(?:score\.json|sound-layout\.json|cue-map\.(?:json|csv)|captions\/[a-z0-9-]+\.vtt|stems\/[0-9]+\.wav|preview-mix\.wav|picture\.(?:mp4|webm))$/;
const manifestSchema = z.object({
  format: z.literal(OFFLINE_AV), take: takeSchema, scoreDigest: hash, soundDigest: hash,
  sampleRate: z.literal(RATE), scoreVersion: z.union([z.literal(1), z.literal(2)]),
  roomAcoustics: z.literal(ROOM_ACOUSTICS.state),
  stems: z.array(z.object({ assetId: identity, version: natural, sha256: hash,
    file: z.string().regex(/^stems\/[0-9]+\.wav$/).nullable(),
  }).strict()).max(MAX_STEMS),
  picture: pictureType.nullable(), mix: z.boolean(), captionLanguages: z.array(language).max(16),
  files: z.array(z.object({ path: z.string().regex(fileName), bytes: natural, sha256: hash }).strict()).max(MAX_FILES - 1),
}).strict();
export type OfflineAvManifest = z.infer<typeof manifestSchema>;

interface BytesWithDigest { bytes: Uint8Array; sha256: string }
export interface OfflineAvInput {
  take: z.infer<typeof takeSchema>;
  score: unknown;
  scoreDigest: string;
  sound: SoundExchange;
  soundDigest: string;
  occurrences: z.input<typeof occurrenceSchema>[];
  captions: z.input<typeof captionSchema>[];
  /** Already-authorized copies, by version and digest. Null records a missing stem. No access decision is made here. */
  stems: readonly { assetId: string; version: number; bytes: Uint8Array | null }[];
  mix?: BytesWithDigest;
  /** Optional already encoded picture. The packer performs no encoding. */
  picture?: BytesWithDigest & { mediaType: z.infer<typeof pictureType> };
}

function markerTime(sample: number, round: (ms: number) => number) {
  const ms = round(sample / 48);
  const hours = Math.floor(ms / 3_600_000), minutes = Math.floor(ms / 60_000) % 60;
  const seconds = Math.floor(ms / 1000) % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(ms % 1000).padStart(3, "0")}`;
}

const vttText = (text: string) => text.replace(/\s+/g, " ").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const sameTake = (a: z.infer<typeof takeSchema>, b: z.infer<typeof takeSchema>) => canonicalJson(a) === canonicalJson(b);
const stemKey = (value: { assetId: string; version: number }) => JSON.stringify([value.assetId, value.version]);

function pcm(bytes: Uint8Array) {
  const info = readWavInfo(bytes);
  if ("problem" in info || info.encoding !== "pcm-int" || info.sampleRate !== RATE || ![1, 2].includes(info.channels)) {
    throw new Error("Offline AV media must be 48 kHz mono or stereo integer PCM WAV");
  }
  return info;
}

function pictureSignature(bytes: Uint8Array, mediaType: z.infer<typeof pictureType>) {
  const mp4 = bytes.length >= 16 && String.fromCharCode(...Array.from(bytes.subarray(4, 8))) === "ftyp";
  const webm = bytes.length >= 16 && [0x1a, 0x45, 0xdf, 0xa3].every((v, i) => bytes[i] === v) &&
    String.fromCharCode(...Array.from(bytes.subarray(0, 128))).includes("webm");
  if (!(mediaType === "video/mp4" ? mp4 : webm)) throw new Error("Picture does not have the declared container signature");
}

/** Writes a bounded store-only ZIP from a frozen score and verified local media copies. */
export async function buildOfflineAv(input: OfflineAvInput) {
  const score = scoreType.parse(input.score), take = takeSchema.parse(input.take);
  const snapshot = structuredClone(input.sound);
  const occurrences = z.array(occurrenceSchema).max(10000).parse(input.occurrences);
  const captions = z.array(captionSchema).max(20000).parse(input.captions);
  const picture = input.picture ? { ...input.picture, mediaType: pictureType.parse(input.picture.mediaType) } : undefined;
  const media = [...input.stems.flatMap(stem => stem.bytes ? [stem.bytes] : []), ...(input.mix ? [input.mix.bytes] : []), ...(picture ? [picture.bytes] : [])];
  if (input.stems.length > MAX_STEMS || media.reduce((n, bytes) => n + bytes.length, 0) > MAX_BYTES) throw new Error("Offline AV exceeds the local media budget");
  const stems = new Map(input.stems.map(stem => [stemKey(stem), stem.bytes?.slice() ?? null]));
  if (stems.size !== input.stems.length) throw new Error("Repeated stem input");
  const mix = input.mix && { sha256: input.mix.sha256, bytes: input.mix.bytes.slice() };
  if (picture) picture.bytes = picture.bytes.slice();
  const scoreDigest = hash.parse(input.scoreDigest), soundDigest = hash.parse(input.soundDigest);
  if (await sha256(canonicalJson(score)) !== scoreDigest) throw new Error("Frozen score digest mismatch");
  const soundRead = await readSoundExchange(canonicalJson(snapshot), { digest: soundDigest });
  if (!soundRead.ok || !sameTake(take, soundRead.manifest.take)) throw new Error("Sound layout differs from the pinned frozen take");
  const sound = soundRead.manifest, timeBase = sound.timeBase;
  const expectedTickRate = score.version === 2 ? SCORE48_TICKS_PER_SECOND : TICKS_PER_SECOND;
  if (timeBase.ticksPerSecond !== expectedTickRate ||
    timeBase.frameRate.numerator * score.frameRate.den !== score.frameRate.num * timeBase.frameRate.denominator) {
    throw new Error("Sound and score use different timing bases");
  }
  const bytes: Record<string, Uint8Array> = {};
  const write = (file: string, text: string) => { bytes[file] = encoder.encode(text); };
  write("score.json", canonicalJson(score));
  write("sound-layout.json", canonicalJson(sound));
  const declared = new Set(sound.stems.map(stemKey));
  if (declared.size !== sound.stems.length || Array.from(stems.keys()).some(name => !declared.has(name))) {
    throw new Error("Stem identities differ from the frozen layout");
  }
  const stemFiles = [];
  for (let i = 0; i < sound.stems.length; i++) {
    const stem = sound.stems[i];
    const clip = stems.get(stemKey(stem));
    const file = clip ? `stems/${i + 1}.wav` : null;
    if (clip && file) {
      const info = pcm(clip), channelOrder = CHANNEL_ORDER[info.channels === 1 ? "mono" : "stereo"];
      if (clip.length !== stem.byteLength || await sha256(clip) !== stem.sha256 || info.channels !== stem.channels ||
        info.frames !== stem.frames || info.sampleRate !== stem.sampleRate ||
        !["audio/wav", "audio/wave", "audio/x-wav"].includes(stem.mediaType) ||
        canonicalJson(channelOrder) !== canonicalJson(stem.channelOrder)) throw new Error(`Stem ${i + 1} differs from the frozen WAV metadata`);
      bytes[file] = clip;
    }
    stemFiles.push({ assetId: stem.assetId, version: stem.version, sha256: stem.sha256, file });
  }
  if (mix) {
    if (pcm(mix.bytes).channels !== 2 || await sha256(mix.bytes) !== mix.sha256) throw new Error("Preview mix must match its pinned stereo 48 kHz PCM bytes");
    bytes["preview-mix.wav"] = mix.bytes;
  }
  if (picture) {
    pictureSignature(picture.bytes, picture.mediaType);
    if (await sha256(picture.bytes) !== picture.sha256) throw new Error("Picture digest mismatch");
    bytes[picture.mediaType === "video/mp4" ? "picture.mp4" : "picture.webm"] = picture.bytes;
  }
  const saved = new Map(score.cues.map(cue => [cue.id, cue]));
  const byOccurrence = new Map(occurrences.map(row => [row.id, row]));
  if (byOccurrence.size !== occurrences.length || occurrences.some(row => row.projectTick > score.durationTicks || !saved.has(row.cueId))) throw new Error("Invalid or repeated cue occurrence");
  const cueMap = occurrences.map(row => ({
    ...row, title: saved.get(row.cueId)!.label ?? row.cueId, sourceSample: tickToSample(row.projectTick, timeBase, RATE),
    frame: tickToFrame(row.outputSample, { ...timeBase, ticksPerSecond: RATE }),
  }));
  if (cueMap.some((row, i) => i > 0 && cueMap[i - 1].outputSample > row.outputSample)) throw new Error("Cue occurrences must be in playback order");
  write("cue-map.json", canonicalJson(cueMap));
  write("cue-map.csv", csv(["Occurrence", "Cue", "Visit pass", "Label", "Project tick", "Source sample", "Output sample", "Frame", "State"],
    cueMap.map(row => [row.id, row.cueId, row.pass, row.title, row.projectTick, row.sourceSample, row.outputSample, row.frame, row.state])));
  const languages = Array.from(new Set(captions.map(row => row.language))).sort();
  if (languages.length > 16 || new Set(captions.map(c => JSON.stringify([c.language, c.occurrenceId]))).size !== captions.length) throw new Error("Invalid or repeated caption tracks");
  const byLanguage = new Map(languages.map(lang => [lang, new Map<string, typeof captions[number]>()]));
  for (const row of captions) {
    const occurrence = byOccurrence.get(row.occurrenceId);
    if (!occurrence || occurrence.state !== "fired" || row.endSample <= occurrence.outputSample) throw new Error("Captions require a fired cue occurrence and a positive span");
    byLanguage.get(row.language)!.set(row.occurrenceId, row);
  }
  const essentials = cueMap.filter(row => row.state === "fired" && row.essential);
  if (essentials.length && (!languages.length || essentials.some(row => languages.some(lang => !byLanguage.get(lang)!.has(row.id))))) throw new Error("An essential cue lacks a caption equivalent");
  for (const [lang, rows] of Array.from(byLanguage)) {
    const blocks = cueMap.flatMap((cue, i) => {
      const caption = rows.get(cue.id);
      return caption ? [`${i + 1}\n${markerTime(cue.outputSample, Math.floor)} --> ${markerTime(caption.endSample, Math.ceil)}\n${vttText(caption.text)}`] : [];
    });
    write(`captions/${lang}.vtt`, `WEBVTT\n\n${blocks.join("\n\n")}\n`);
  }
  if (Object.values(bytes).reduce((n, data) => n + data.length, 0) > MAX_BYTES) throw new Error("Offline AV exceeds the local bundle budget");
  const files = await Promise.all(Object.keys(bytes).sort().map(async path => ({ path, bytes: bytes[path].length, sha256: await sha256(bytes[path]) })));
  const manifest = manifestSchema.parse({
    format: OFFLINE_AV, take, scoreVersion: score.version, scoreDigest, soundDigest, sampleRate: RATE,
    roomAcoustics: sound.roomAcoustics, stems: stemFiles, picture: picture?.mediaType ?? null, mix: !!mix, captionLanguages: languages, files,
  });
  const manifestText = canonicalJson(manifest), manifestDigest = await sha256(manifestText);
  write("manifest.json", manifestText);
  return { manifest, manifestDigest, archive: zipSync(bytes, { level: 0, mtime: new Date("2000-01-01T00:00:00") }) };
}

/** Checks a bundle against the manifest digest delivered by the operator. No bytes reach an output sink. */
export async function readOfflineAv(archive: Uint8Array, expectedManifestDigest: string) {
  if (archive.length > MAX_BYTES + 1024 * 1024) throw new Error("Offline AV archive exceeds the local limit");
  const seen = new Set<string>();
  let size = 0;
  const files = unzipSync(archive, { filter: file => {
    if (file.compression !== 0 || file.originalSize !== file.size || seen.has(file.name) ||
      (file.name !== "manifest.json" && !fileName.test(file.name))) throw new Error("Unexpected offline AV archive entry");
    size += file.originalSize;
    seen.add(file.name);
    if (size > MAX_BYTES + 64 * 1024 || seen.size > MAX_FILES) throw new Error("Offline AV archive exceeds its entry budget");
    return true;
  } });
  const raw = files["manifest.json"];
  if (!raw || raw.length > 64 * 1024 || await sha256(raw) !== expectedManifestDigest) throw new Error("Offline AV manifest digest mismatch");
  const manifest = manifestSchema.parse(JSON.parse(decoder.decode(raw)));
  if (manifest.files.length + 1 !== seen.size || new Set(manifest.files.map(file => file.path)).size !== manifest.files.length) throw new Error("Archive inventory differs from the manifest");
  for (const entry of manifest.files) {
    const bytes = files[entry.path];
    if (!bytes || bytes.length !== entry.bytes || await sha256(bytes) !== entry.sha256) throw new Error(`Archived file differs from manifest: ${entry.path}`);
  }
  if (!files["score.json"] || await sha256(files["score.json"]) !== manifest.scoreDigest) throw new Error("Frozen score is missing or different");
  const sound = files["sound-layout.json"] && await readSoundExchange(decoder.decode(files["sound-layout.json"]), { digest: manifest.soundDigest });
  if (!sound || !sound.ok || !sameTake(manifest.take, sound.manifest.take)) throw new Error("Frozen sound layout is missing or different");
  return { manifest, files };
}
