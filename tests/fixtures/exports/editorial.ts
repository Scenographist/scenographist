import { editorialPlan, type EditorialPlan } from "../../../shared/export/editorial";
import { canonicalJson, sha256Hex } from "../../../shared/export/take-publication";
import { encodeWav16 } from "../../../shared/sound/wav";

const header = new TextEncoder().encode("P6\n4 4\n255\n");
export function markerFrame(frame: number) {
  const file = new Uint8Array(header.length + 48);
  file.set(header);
  for (let i = header.length; i < file.length; i += 3) file.set([frame >> 8, frame & 255, 127], i);
  return file;
}
export async function editorialFixture(rate = { num: 24, den: 1 }) {
  const files = new Map<string, Uint8Array>();
  for (const [dir, start] of [["media/a", 1001], ["media/b", 2001]] as const)
    for (let i = start; i < start + 56; i++) files.set(`${dir}/frame-${String(i).padStart(6, "0")}.ppm`, markerFrame(i));
  const pcm = new Float32Array(100000);
  pcm[111] = 0.5; pcm[117] = 0.75;
  files.set("audio/linked.wav", encodeWav16([pcm], 48000));
  const draft: EditorialPlan = {
    format: "scenographist.editorial/1", takeId: "synthetic-take", revision: 9, takeDigest: "a".repeat(64), rate,
    clips: ["a", "b"].map((name, i) => ({
      shotId: name, label: "Shot " + name, cut: { first: 1005 + 1000 * i, count: 48 },
      handles: { before: 4, after: 4 }, picture: { directory: "media/" + name,
        extension: "ppm", kind: "review_proxy", rate, first: 1001 + 1000 * i, count: 56 },
      audio: { path: "audio/linked.wav", startSample: 100, offsetSamples: i ? 17 : 11 },
    })),
    inventory: await Promise.all(Array.from(files, async ([path, data]) => ({ path, bytes: data.length, sha256: await sha256Hex(data) }))),
  };
  const plan = editorialPlan.parse(draft);
  return { plan, files, digest: await sha256Hex(canonicalJson(plan)) };
}
