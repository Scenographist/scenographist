/** Writes display proofs (#568) and the masters they were made from, for scripts/receiving/check_display_proof.py. */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { COLOR_CONFIG_DIGEST } from "../../native/render/color";
import { fromHalf, writeExr } from "../../native/render/exr";
import { displayTransform, makeProof, proofFrames } from "../../native/render/proof";
import { renderStill } from "../../native/render/still";
import { fixtureTake } from "../../native/render/testing/fixture";

const [out] = process.argv.slice(2);
if (!out) throw new Error("Usage: node --import tsx scripts/receiving/display-proof-fixture.ts OUTPUT");

// Frame 0 holds every number a 16-bit float master can store. Each channel has them in another order, so swapped channels show.
const every = Float32Array.from({ length: 65536 * 3 }, (_, i) => {
  const value = fromHalf((Math.floor(i / 3) + (i % 3) * 21845) % 65536);
  return Number.isFinite(value) ? value : 0;
});
const take = fixtureTake(), rendered = renderStill(take.bundle, { takeDigest: take.digest, cameraId: take.manifest.cameras[0].id, profile: "preview", seed: 7 }, "display-proof-fixture").raster;
const masters = [
  { index: 0, exr: writeExr(every, 256, 256) },
  { index: 1, exr: writeExr(rendered.linear, rendered.width, rendered.height) },
];
await mkdir(out);
for (const { index, exr } of masters) await writeFile(join(out, `master-${index}.exr`), exr, { flag: "wx" });
const proofs = [0, -2, 3].map((stops) => ({ stops, transform: displayTransform(stops) }));
for (const { stops, transform } of proofs) {
  await writeFile(join(out, `proof${stops}.json`), JSON.stringify(makeProof(take.digest, masters, transform), null, 2), { flag: "wx" });
  for (const { index, rgb } of proofFrames(masters, transform)) await writeFile(join(out, `shown${stops}-${index}.rgb`), rgb, { flag: "wx" });
}
await writeFile(join(out, "case.json"), JSON.stringify({ stops: proofs.map((p) => p.stops), colorConfigSha256: COLOR_CONFIG_DIGEST }, null, 2), { flag: "wx" });
