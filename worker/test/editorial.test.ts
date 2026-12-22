import { expect, it } from "vitest";
import { buildEditorial, editorialPlan } from "../../shared/export/editorial";
import { canonicalJson, sha256Hex } from "../../shared/export/take-publication";
import { editorialFixture } from "../../tests/fixtures/exports/editorial";

const pin = async (value: unknown) => sha256Hex(canonicalJson(editorialPlan.parse(value)));

it.each([{ num: 24, den: 1 }, { num: 2997, den: 100 }, { num: 30000, den: 1001 }])(
  "preserves frame identity, rational rate and audio offsets at $num/$den", async rate => {
    const f = await editorialFixture(rate);
    const out = await buildEditorial(f.plan, f.digest, f.files);
    expect(out.timeline.metadata).toMatchObject({ rate, durationFrames: 96 });
    expect(out.receipt.frames.map(c => [c.cut.first, c.firstTimelineFrame])).toEqual([[1005, 0], [2005, 48]]);
    const track = out.timeline.tracks.children[1].children;
    expect(track).toMatchObject([
      { source_range: { start_time: { value: 111, rate: 48000 } } },
      { source_range: { start_time: { value: 117, rate: 48000 } } },
    ]);
  },
);

it("checks the requested handles before clamping and checks files independently of the declared interval", async () => {
  const f = await editorialFixture();
  const broken = structuredClone(f.plan);
  broken.clips[1].picture.count = 52;
  await expect(buildEditorial(broken, await pin(broken), f.files)).rejects.toThrow("b: requested frame 2053 is outside");
  f.files.delete("media/b/frame-002053.ppm");
  await expect(buildEditorial(f.plan, f.digest, f.files)).rejects.toThrow("b: missing required frame 2053");
});

it("holds unresolved rate decisions, retimes, effects and changed media", async () => {
  const f = await editorialFixture();
  const mismatch = structuredClone(f.plan);
  mismatch.rate = { num: 25, den: 1 };
  await expect(buildEditorial(mismatch, await pin(mismatch), f.files)).rejects.toThrow("choose Keep duration");
  mismatch.clips.forEach(c => { c.rateDecision = "keep_frame_count"; });
  await expect(buildEditorial(mismatch, await pin(mismatch), f.files)).rejects.toThrow("unsupported speed change");
  mismatch.clips.forEach(c => { c.rateDecision = "keep_duration"; });
  expect((await buildEditorial(mismatch, await pin(mismatch), f.files)).receipt.durationFrames).toBe(100);
  mismatch.clips[0].effects = ["dissolve"];
  await expect(buildEditorial(mismatch, await pin(mismatch), f.files)).rejects.toThrow("unsupported effect");
  f.files.get("media/a/frame-001001.ppm")![13] ^= 1;
  await expect(buildEditorial(f.plan, f.digest, f.files)).rejects.toThrow("differs from approved bytes");
});
