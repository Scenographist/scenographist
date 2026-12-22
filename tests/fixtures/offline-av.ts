import { canonicalJson, sha256Hex } from "../../shared/export/take-publication";
import { emptyScore48 } from "../../shared/playback/score48";
import { SOUND_EXCHANGE, type SoundExchange } from "../../shared/sound/exchange";
import type { OfflineAvInput } from "../../shared/sound/offline-av";
import { encodeWav16 } from "../../shared/sound/wav";

export async function offlineAvFixture(): Promise<OfflineAvInput> {
  const take = { takeId: "take-a", digest: "a".repeat(64), sceneRevision: 5 };
  const score = { ...emptyScore48(), durationTicks: 96000, loop: { start: 0, end: 96000 }, cues: [
    { id: "light", order: 0, label: "Light <up>", trigger: { type: "time", at: 48000 }, changes: [] },
    { id: "hold", order: 1, trigger: { type: "manual", at: 72000 }, changes: [] },
  ] };
  const wav = encodeWav16([Float32Array.from([1, 0, 0]), Float32Array.from([0, 1, 0])], 48000);
  const sha256 = await sha256Hex(wav), reference = { assetId: "stereo", version: 2, sha256 };
  const sound: SoundExchange = {
    format: SOUND_EXCHANGE, take, roomAcoustics: "unmeasured", frame: { units: "metres", handedness: "right", upAxis: "Y" },
    timeBase: { ticksPerSecond: 48000, frameRate: { numerator: 24, denominator: 1 } },
    emitters: [{
      id: "stereo-emitter", name: "Stereo", kind: "ambient", stem: reference,
      gainDb: 0, muted: false, anchorObjectId: null, position_m: null, distance: null,
    }],
    stems: [{ ...reference, mediaType: "audio/wav", byteLength: wav.length, channels: 2, channelOrder: ["L", "R"], sampleRate: 48000, frames: 3 }],
    cues: [{ id: "light", emitterId: "stereo-emitter", tick: 48000, kind: "one_shot" }],
  };
  return {
    take, score, scoreDigest: await sha256Hex(canonicalJson(score)), sound, soundDigest: await sha256Hex(canonicalJson(sound)),
    stems: [{ assetId: "stereo", version: 2, bytes: wav }],
    occurrences: [
      { id: "light-1", cueId: "light", pass: 0, projectTick: 48000, outputSample: 48000, state: "fired", essential: true },
      { id: "held", cueId: "hold", pass: 0, projectTick: 72000, outputSample: 72000, state: "held", essential: true },
      { id: "light-2", cueId: "light", pass: 1, projectTick: 48000, outputSample: 144000, state: "fired", essential: true },
    ],
    captions: ["en", "fr"].flatMap(lang => [
      { occurrenceId: "light-1", language: lang, endSample: 60000, text: lang === "en" ? "Light <up>" : "Éclairage" },
      { occurrenceId: "light-2", language: lang, endSample: 168000, text: lang === "en" ? "Light returns" : "Retour lumière" },
    ]),
  };
}
