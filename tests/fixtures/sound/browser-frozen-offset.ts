import { TakeScheduler } from "../../../client/src/lib/sound/take-clock";
import { twoRoom } from "../../../client/src/test/sound/two-room";
import { canonicalJson, sha256Hex } from "../../../shared/export/take-publication";
import { readSoundExchange } from "../../../shared/sound/exchange";
import { dbToGain } from "../../../shared/sound/listener";
import { buildOfflineAv, readOfflineAv } from "../../../shared/sound/offline-av";
import { predict } from "../../../shared/sound/portal";
import { offlineAvFixture } from "../offline-av";

export async function browserFrozenOffset() {
  const sampleRate = 48000;
  const prediction = await predict(twoRoom({
    source: { x: -1, y: 1.5, z: 0 },
    listener: { x: 2.43, y: 1.5, z: 0 },
  }), sampleRate);
  const input = await offlineAvFixture();
  input.sound.emitters[0].gainDb = -6;
  input.soundDigest = await sha256Hex(canonicalJson(input.sound));
  const { archive, manifestDigest } = await buildOfflineAv(input);

  async function render(seekTick: number) {
    const { manifest, files } = await readOfflineAv(archive, manifestDigest);
    const sound = await readSoundExchange(new TextDecoder().decode(files["sound-layout.json"]), { digest: manifest.soundDigest });
    const stemFile = manifest.stems[0]?.file;
    if (!sound.ok || !stemFile) throw new Error("The frozen reference stem is unavailable");
    const { emitters: [emitter], stems: [stem], cues, timeBase } = sound.manifest;
    const audio = new OfflineAudioContext(2, sampleRate * 2, sampleRate);
    const wav = files[stemFile];
    const clip = await audio.decodeAudioData(wav.slice().buffer);
    const gain = audio.createGain();
    gain.gain.value = dbToGain(emitter.gainDb);
    gain.connect(audio.destination);
    let source: AudioBufferSourceNode | undefined;
    const scheduler = new TakeScheduler({
      cues, timeBase, sampleRate, lookahead: 1.5,
      clock: { now: () => audio.currentTime },
      stems: { [emitter.id]: clip.length },
      sink: {
        start(_emitterId, _cueId, when, offsetFrames) {
          source = audio.createBufferSource();
          source.buffer = clip;
          source.connect(gain);
          source.start(when + prediction.onsetSamples / sampleRate, offsetFrames / sampleRate);
        },
        stop(_emitterId, when) { source?.stop(when); },
      },
    });
    if (seekTick !== 0) scheduler.seek(seekTick);
    scheduler.play("offline reference");
    const rendered = await audio.startRendering();
    const channels = stem.channelOrder.map((channel, index) => {
      const impulses: { sample: number; peak: number }[] = [];
      rendered.getChannelData(index).forEach((peak, sample) => {
        if (Math.abs(peak) > 1e-6) impulses.push({ sample, peak });
      });
      return { channel, decodedPeak: clip.getChannelData(index)[index], impulses };
    });
    return { take: manifest.take, gainDb: emitter.gainDb, cues: scheduler.log, channels };
  }

  const fromStart = await render(0);
  input.sound.emitters[0].gainDb = -20;
  input.stems[0].bytes?.fill(0);
  const reopenedAfterSeek = await render(47900);
  return {
    distanceM: prediction.distanceM, sampleRate, onsetSamples: prediction.onsetSamples,
    path: prediction.path, manifestDigest, fromStart, reopenedAfterSeek,
  };
}
