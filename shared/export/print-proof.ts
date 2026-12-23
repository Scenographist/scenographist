import { z } from "zod";
import { sectionCut } from "../lens/arch/plan";
import type { Scene } from "../scene";
import { canonicalJson, sha256Hex } from "./take-publication";

const sha = z.string().regex(/^[a-f0-9]{64}$/);
const label = z.string().trim().min(1).max(200);
const mm = z.number().finite().min(80).max(3000);
const coordinate = z.number().finite().min(-10000).max(10000);
const point = z.object({ x: coordinate, z: coordinate }).strict();
const glyphFont = z.object({ id: z.enum(["latin", "arabic", "japanese"]), sha256: sha }).strict();
export const drawingProofRequest = z.object({
  format: z.literal("scenographist.print-proof/1"), takeId: label, takeDigest: sha,
  issue: z.number().int().min(1).max(100000), cut: z.object({ from: point, to: point }).strict(),
  scale: z.union([z.literal(20), z.literal(25), z.literal(50), z.literal(100), z.literal(200)]),
  paper: z.object({ width_mm: mm, height_mm: mm, bleed_mm: z.number().finite().min(0).max(25), finish: label }).strict(),
  labels: z.array(z.object({ lang: z.enum(["en", "tr", "ar", "ja"]), text: label }).strict()).min(1).max(12),
  fonts: z.array(glyphFont).min(1).max(3),
}).strict();
export type DrawingProofRequest = z.infer<typeof drawingProofRequest>;

export async function prepareDrawingProof(scene: Scene, raw: unknown) {
  const request = drawingProofRequest.parse(raw);
  if (request.paper.width_mm + 2 * request.paper.bleed_mm > 3000 ||
    request.paper.height_mm + 2 * request.paper.bleed_mm > 3000) throw new Error("Print media exceeds the proof profile");
  const fontNames = new Set(request.fonts.map(f => f.id));
  if (!fontNames.has("latin")) throw new Error("Missing font for drawing labels");
  if (fontNames.size !== request.fonts.length) throw new Error("Duplicate print font");
  for (const row of request.labels) {
    const required = row.lang === "ar" ? "arabic" : row.lang === "ja" ? "japanese" : "latin";
    if (!fontNames.has(required)) throw new Error(`Missing font for ${row.lang}`);
  }
  const cut = sectionCut(scene.objects, request.cut.from, request.cut.to);
  if (!cut.pieces.length || cut.pieces.length > 500 || cut.length < 1e-6) throw new Error("Select a section that crosses supported geometry");
  const basis = { format: request.format, takeId: request.takeId, revision: scene.revision,
    takeDigest: request.takeDigest, sceneId: scene.id, issue: request.issue, cut: request.cut, scale: request.scale,
    paper: request.paper, fonts: request.fonts, labels: request.labels, units: "millimetres_on_paper",
    section: cut.pieces.map(p => ({ id: p.id, name: p.name, s0: p.s0, s1: p.s1, y0: p.y0, y1: p.y1 })) };
  return { ...basis, digest: await sha256Hex(canonicalJson(basis)) };
}

export type DrawingProof = Awaited<ReturnType<typeof prepareDrawingProof>>;

export async function verifyReprint(pdf: Uint8Array, expected: string) {
  if (!sha.safeParse(expected).success || await sha256Hex(pdf) !== expected) throw new Error("Released PDF digest mismatch");
  return pdf;
}
