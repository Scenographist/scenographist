import { predict } from "../../../shared/sound/portal";
import { twoRoom, withPortal } from "../../../client/src/test/sound/two-room";

export async function browserPortalFixture() {
  const rate = 48000;
  const first = twoRoom();
  const models = await Promise.all([predict(first, rate), predict(withPortal(first, { open: false }), rate)]);
  const renders = await Promise.all(models.map(async model => {
    const audio = new OfflineAudioContext(1, 9600, rate);
    const input = audio.createBuffer(1, 1, rate);
    input.getChannelData(0)[0] = 1;
    const source = audio.createBufferSource();
    const gain = audio.createGain();
    source.buffer = input;
    gain.gain.value = model.gain;
    source.connect(gain).connect(audio.destination);
    source.start((4800 + model.onsetSamples) / rate);
    const samples = (await audio.startRendering()).getChannelData(0);
    const onset = samples.findIndex(value => Math.abs(value) > 1e-6);
    return { path: model.path, basis: model.basis.coefficient, onset, peak: samples[onset],
      audibleSamples: samples.filter(value => Math.abs(value) > 1e-6).length };
  }));
  return { rate, renders, relativeDb: 20 * Math.log10(renders[1].peak / renders[0].peak) };
}
