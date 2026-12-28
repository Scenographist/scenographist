/**
 * The product's own answers to the read-only scene questions a model may ask
 * (#1169). A response lists each question with the digest of the answer it was
 * given; working it out again here shows that the model was told the truth
 * about this revision. The shared cases keep both repositories equal.
 */
import { z } from "zod";
import { canonicalJson, sha256Hex } from "../../shared/export/take-publication";
import type { ModelResponse, SceneToolName } from "./modelContract";

type Vec = { x: number; y: number; z: number };
export interface FrozenScene {
  bounds: object;
  objects: readonly { id: string; name: string; kind: string; position: Vec; size: object; rotation: Vec; locked?: boolean }[];
}
const id = z.string().min(1).max(100);
const inputs = {
  "scene.summary": z.strictObject({}),
  "scene.find": z.strictObject({ text: z.string().min(1).max(100).optional(), kind: z.string().min(1).max(64).optional() }),
  "scene.object": z.strictObject({ id }),
  "scene.distance": z.strictObject({ a: id, b: id }),
};
const MAX_MATCHES = 20;

/** Canonical JSON, or null when the arguments are not the tool's own. */
export function callSceneTool(scene: FrozenScene, tool: SceneToolName, input: unknown): string | null {
  const parsed = inputs[tool].safeParse(input);
  if (!parsed.success) return null;
  const args = parsed.data as Record<string, string | undefined>;
  const by = (wanted?: string) => scene.objects.find((o) => o.id === wanted);
  if (tool === "scene.summary") {
    const kinds: Record<string, number> = Object.create(null);
    for (const o of scene.objects) kinds[o.kind] = (kinds[o.kind] ?? 0) + 1;
    return canonicalJson({ bounds: scene.bounds, kinds: { ...kinds }, objects: scene.objects.length });
  }
  if (tool === "scene.find") {
    const text = args.text?.toLowerCase();
    const found = scene.objects.filter((o) => (text === undefined || o.name.toLowerCase().includes(text)) && (args.kind === undefined || o.kind === args.kind));
    return canonicalJson({ matches: found.slice(0, MAX_MATCHES).map(({ id, name, kind }) => ({ id, name, kind })), total: found.length });
  }
  if (tool === "scene.object") {
    const o = by(args.id);
    if (!o) return canonicalJson({ found: false });
    const { id, name, kind, position, size, rotation } = o;
    return canonicalJson({ found: true, object: { id, name, kind, position, size, rotation, locked: o.locked === true } });
  }
  const a = by(args.a);
  const b = by(args.b);
  if (!a || !b) return canonicalJson({ found: false });
  const metres = Math.hypot(a.position.x - b.position.x, a.position.y - b.position.y, a.position.z - b.position.z);
  return canonicalJson({ found: true, metres: Math.round(metres * 1e6) / 1e6 });
}

/** True when every receipt is the answer this scene gives. */
export async function receiptsHold(scene: FrozenScene | null, receipts: ModelResponse["evidence"]["tools"]): Promise<boolean> {
  for (const r of receipts) {
    let input: unknown;
    try {
      input = JSON.parse(r.inputText);
    } catch {
      return false;
    }
    const result = scene && callSceneTool(scene, r.tool, input);
    if (!result || (await sha256Hex(result)) !== r.resultSha256) return false;
  }
  return true;
}
