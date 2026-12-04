/** #23: pure helpers that turn palette actions into scene operation batches. */
import {
  materialUsage,
  paletteOf,
  PARTS_MATERIALS_KEY,
  type Scene,
  type SceneMaterial,
  type SceneOp,
} from "../../shared/scene";

/** A stable, readable surface colour for a legacy material name. */
export function defaultColor(name: string) {
  let h = 0;
  for (const ch of name.toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const hue = h % 360;
  // HSL(hue, 25%, 55%) to hex.
  const s = 0.25,
    l = 0.55,
    a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + hue / 30) % 12;
    const c = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(c * 255)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

/**
 * Create the palette: one record per distinct legacy material name, then
 * rewrite every surface to the record's id. One batch, one revision.
 */
export function initPaletteOps(scene: Scene): SceneOp[] {
  if (paletteOf(scene)) throw new Error("The scene already has a palette");
  const usage = materialUsage(scene);
  const materials: SceneMaterial[] = [...usage.keys()].map((name, i) => ({
    id: `mat-${i + 1}`,
    name: name.slice(0, 200),
    color: defaultColor(name),
    roughness: 0.7,
    metalness: 0,
  }));
  const ops: SceneOp[] = [
    {
      type: "set scene setting",
      key: PARTS_MATERIALS_KEY,
      value: { materials, locked: false },
    },
  ];
  materials.forEach((m, i) => {
    const name = [...usage.keys()][i];
    for (const s of usage.get(name)!.surfaces)
      ops.push({
        type: "set material",
        id: s.objectId,
        ...(s.partId ? { partId: s.partId } : {}),
        material: m.id,
      });
  });
  return ops;
}

/** Replace one material with another on every surface that uses it. */
export function replaceMaterialOps(
  scene: Scene,
  from: string,
  to: string | null,
): { ops: SceneOp[]; changed: number } {
  const use = materialUsage(scene).get(from);
  const ops: SceneOp[] = (use?.surfaces ?? []).map((s) => ({
    type: "set material",
    id: s.objectId,
    ...(s.partId ? { partId: s.partId } : {}),
    material: to,
  }));
  return { ops, changed: ops.length };
}
