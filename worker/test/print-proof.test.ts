import { expect, it } from "vitest";
import { prepareDrawingProof, verifyReprint } from "../../shared/export/print-proof";
import { sha256Hex } from "../../shared/export/take-publication";
import { proofRequest, proofScene } from "../../tests/fixtures/exports/print-proof";

it("stores a directed section independently of later camera changes and distinguishes reissues", async () => {
  const original = proofScene(), a = await prepareDrawingProof(original, proofRequest);
  const edited = structuredClone(original);
  edited.objects.push({ ...edited.objects[0], kind: "camera", id: "review-camera", position: { x: 12, y: 2, z: 3 } });
  const b = await prepareDrawingProof(edited, proofRequest);
  expect(b.section).toEqual(a.section);
  expect(b.digest).toBe(a.digest);
  const changed = await prepareDrawingProof(original, { ...proofRequest, issue: 2, cut: { from: { x: 6, z: 0 }, to: { x: -6, z: 0 } } });
  expect(changed.digest).not.toBe(a.digest);
  expect(changed.section).not.toEqual(a.section);
  expect(a.paper).toMatchObject({ width_mm: 2000, height_mm: 1000, bleed_mm: 5 });
});

it("holds missing fonts or source geometry and refuses a changed PDF reprint", async () => {
  const proof = proofScene();
  await expect(prepareDrawingProof(proof, { ...proofRequest, fonts: proofRequest.fonts.slice(0, 1) })).rejects.toThrow("Missing font");
  await expect(prepareDrawingProof({ ...proof, objects: [] }, proofRequest)).rejects.toThrow("crosses supported geometry");
  const pdf = Uint8Array.of(10, 74, 82);
  const digest = await sha256Hex(pdf);
  expect(await verifyReprint(pdf, digest)).toBe(pdf);
  await expect(verifyReprint(Uint8Array.of(10, 74, 83), digest)).rejects.toThrow("digest");
});
