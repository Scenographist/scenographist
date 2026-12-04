/**
 * "From blockout" (#12): the scene's object boxes as the coarse layout sent
 * to the World API. The API has no layout input (docs/providers.md), so the
 * layout is a structured list of boxes in metres, rendered into the text
 * prompt after the designer's own words.
 */
import type { Scene } from "../../shared/scene";

export interface LayoutBox {
  name: string;
  kind: string;
  /** Box centre, metres. */
  position: { x: number; y: number; z: number };
  size: { width: number; depth: number; height: number };
  /** Degrees about the vertical axis. */
  rotationY: number;
}
export interface BlockoutLayout {
  bounds: Scene["bounds"];
  boxes: LayoutBox[];
}

const round = (v: number) => Math.round(v * 100) / 100;

/** Every visible object box except worlds, figures and openings. */
export function blockoutLayout(scene: Pick<Scene, "bounds" | "objects">): BlockoutLayout {
  return {
    bounds: scene.bounds,
    boxes: scene.objects
      .filter((o) => o.visible && !["world", "figure", "opening"].includes(o.kind))
      .map((o) => ({
        name: o.name,
        kind: o.kind,
        position: { x: round(o.position.x), y: round(o.position.y), z: round(o.position.z) },
        size: { width: round(o.size.width), depth: round(o.size.depth), height: round(o.size.height) },
        rotationY: round(o.rotation.y),
      })),
  };
}

/** The World API text prompt for a layout, within `limit` characters. */
export function layoutPrompt(layout: BlockoutLayout, prompt: string | null, limit = 2000) {
  const b = layout.bounds;
  const head = [
    prompt?.trim() || "An environment around a set.",
    `Leave clear a set area ${b.width} m wide, ${b.depth} m deep and ${b.height} m high, centred at the origin, floor at y = 0.`,
    "Boxes in metres (x across, z depth, y up; centre and size):",
  ].join(" ");
  const lines: string[] = [];
  let length = head.length;
  for (const box of layout.boxes) {
    const line = `${box.name} (${box.kind}) at ${box.position.x}, ${box.position.y}, ${box.position.z}; ${box.size.width} × ${box.size.depth} × ${box.size.height}${box.rotationY ? `, turned ${box.rotationY}°` : ""}.`;
    if (length + line.length + 1 > limit) break;
    lines.push(line);
    length += line.length + 1;
  }
  return [head, ...lines].join("\n");
}
