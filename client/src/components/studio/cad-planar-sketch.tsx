import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { planarCrossingEdges, type PlanarCad } from "@shared/native-cad/planar";

const starter: PlanarCad = {
  version: 2, units: "m", id: "panel", revision: 0, tolerance: 1e-7,
  workplane: { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0] },
  profile: {
    id: "outline", outer: [[0, 0], [2, 0], [2, 0.8], [1.5, 0.8], [1.5, 1], [0, 1], [0, 0]],
    holes: [{ id: "opening", loop: [[0.3, 0.3], [0.6, 0.3], [0.6, 0.5], [0.3, 0.5], [0.3, 0.3]] }],
  },
  extrusion: { id: "thickness", distance: 0.1 },
  pockets: [{ id: "pocket", loop: [[0.9, 0.2], [1.3, 0.2], [1.3, 0.5], [0.9, 0.5], [0.9, 0.2]], depth: 0.05 }],
};

type Point = [number, number];
type Dimension = { original: number; text: string };
const millimetres = (original: number): Dimension => ({ original, text: String(original * 1000) });
const metres = ({ original, text }: Dimension) => {
  if (!text.trim()) return NaN;
  return text === String(original * 1000) ? original : Number(text) / 1000;
};

export interface PlanarSketch {
  base: PlanarCad;
  vertices: [Dimension, Dimension][];
  closed: boolean;
  extrusion: Dimension;
  pockets: Dimension[];
}

export function planarSketch(base = starter): PlanarSketch {
  return {
    base, closed: true,
    vertices: base.profile.outer.slice(0, -1).map(([u, v]) => [millimetres(u), millimetres(v)]),
    extrusion: millimetres(base.extrusion.distance),
    pockets: base.pockets.map(pocket => millimetres(pocket.depth)),
  };
}

function sketchPoints(sketch: PlanarSketch): Point[] {
  return sketch.vertices.map(([u, v]) => [metres(u), metres(v)]);
}

export function sketchProblem(sketch: PlanarSketch) {
  const outline = sketchPoints(sketch);
  if (outline.some(point => !point.every(Number.isFinite))) return "Enter U and V for each vertex.";
  const crossing = planarCrossingEdges(outline, sketch.closed);
  if (crossing) return `Edges ${crossing[0] + 1} and ${crossing[1] + 1} cross or touch.`;
  if (!sketch.closed) return "Profile open. Close it to add the final edge and preview the solid.";
  return null;
}

export function planarSketchRecipe(sketch: PlanarSketch): PlanarCad {
  const problem = sketchProblem(sketch);
  if (problem) throw new Error(problem);
  const outline = sketchPoints(sketch);
  const distance = metres(sketch.extrusion);
  if (!Number.isFinite(distance)) throw new Error("Enter the extrusion distance.");
  const pockets = sketch.base.pockets.map((pocket, index) => {
    const depth = metres(sketch.pockets[index]);
    if (!Number.isFinite(depth)) throw new Error(`Enter the depth for pocket ${pocket.id}.`);
    return { ...pocket, depth };
  });
  return {
    ...sketch.base,
    profile: { ...sketch.base.profile, outer: [...outline, outline[0]] },
    extrusion: { ...sketch.base.extrusion, distance },
    pockets,
  };
}

function SketchDrawing({ sketch, active }: { sketch: PlanarSketch; active: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const node = canvas.current;
    const ctx = node?.getContext("2d");
    if (!node || !ctx) return;
    const { width, height } = node;
    ctx.clearRect(0, 0, width, height);
    const outline = sketchPoints(sketch);
    const inner = [...sketch.base.profile.holes, ...sketch.base.pockets];
    const points = [...outline, ...inner.flatMap(feature => feature.loop)].filter(point => point.every(Number.isFinite));
    if (!points.length) return;
    const xs = points.map(([u]) => u), ys = points.map(([, v]) => v);
    const minU = Math.min(...xs), minV = Math.min(...ys);
    const spanU = Math.max(...xs) - minU, spanV = Math.max(...ys) - minV;
    const scale = Math.min((width - 52) / Math.max(spanU, 1e-6), (height - 48) / Math.max(spanV, 1e-6));
    const plot = ([u, v]: Point): Point => [
      (width - spanU * scale) / 2 + (u - minU) * scale,
      (height + spanV * scale) / 2 - (v - minV) * scale,
    ];
    const styles = getComputedStyle(node);
    const colour = (token: string) => `hsl(${styles.getPropertyValue(token).trim()})`;
    const complete = outline.every(point => point.every(Number.isFinite));
    const crossing = complete ? planarCrossingEdges(outline, sketch.closed) : null;
    const edges = outline.length - Number(!sketch.closed);
    const currentEdge = Math.min(active, edges - 1);

    const line = (a: Point, b: Point, token: string, dash: number[] = []) => {
      if (![...a, ...b].every(Number.isFinite)) return;
      ctx.strokeStyle = colour(token);
      ctx.setLineDash(dash);
      ctx.beginPath();
      ctx.moveTo(...plot(a));
      ctx.lineTo(...plot(b));
      ctx.stroke();
    };
    ctx.lineWidth = 2;
    for (const { loop } of inner) {
      for (let i = 1; i < loop.length; i++) line(loop[i - 1], loop[i], "--muted-foreground", [5, 5]);
    }
    for (let i = 0; i < edges; i++) {
      const bad = crossing?.includes(i);
      line(outline[i], outline[(i + 1) % outline.length], bad ? "--destructive" : i === currentEdge ? "--primary" : "--foreground", bad ? [8, 4] : []);
    }
    if (!sketch.closed) line(outline[outline.length - 1], outline[0], "--muted-foreground", [9, 7]);
    ctx.fillStyle = colour("--foreground");
    ctx.font = "14px monospace";
    outline.forEach((point, i) => {
      if (point.every(Number.isFinite)) {
        const [x, y] = plot(point);
        ctx.fillText(String(i + 1), x + 5, y - 6);
      }
    });
  }, [sketch, active]);

  return <canvas ref={canvas} width={440} height={220} aria-hidden="true" className="block h-auto w-full rounded border bg-background" />;
}

export function PlanarSketchFields({ sketch, onChange }: { sketch: PlanarSketch; onChange: (sketch: PlanarSketch) => void }) {
  const id = useId();
  const [active, setActive] = useState(0);
  const pendingFocus = useRef<number | null>(null);
  useEffect(() => {
    if (pendingFocus.current !== null) document.getElementById(`${id}-${pendingFocus.current}-0`)?.focus();
    pendingFocus.current = null;
  }, [id, sketch.vertices.length]);
  const problem = sketchProblem(sketch);
  const statusId = `${id}-status`;
  const field = (label: string, dimension: Dimension, update: (dimension: Dimension) => void) => (
    <label className="block">
      {label}
      <Input type="number" step="any" className="h-11" value={dimension.text}
        onChange={event => update({ ...dimension, text: event.target.value })} />
    </label>
  );

  return (
    <section aria-label="Planar profile sketch" className="space-y-2">
      <h4 className="font-serif text-xl leading-tight">Outer profile</h4>
      <p className="text-muted-foreground">Coordinates in millimetres on the workplane. Inner outlines stay as authored.</p>
      <SketchDrawing sketch={sketch} active={active} />
      <p id={statusId} role="status" className={problem ? "text-foreground" : "text-muted-foreground"}>
        {problem ?? `Profile closed · active edge ${Math.min(active + 1, sketch.vertices.length)} of ${sketch.vertices.length}`}
      </p>
      <ol aria-label="Profile vertices" className="max-h-64 space-y-1 overflow-y-auto rounded border px-2 py-1">
        {sketch.vertices.map((point, index) => (
          <li key={index} className="grid grid-cols-[auto_1fr_1fr_auto] items-center gap-1"
              aria-current={index === active ? "true" : undefined}>
            <span className="text-muted-foreground">{index + 1}</span>
            {point.map((dimension, axis) => (
              <label key={axis} className="block min-w-0">
                <span aria-hidden="true" className="text-muted-foreground">{axis ? "V" : "U"}</span>
                <Input id={`${id}-${index}-${axis}`} aria-label={`Vertex ${index + 1} ${axis ? "V" : "U"} (mm)`}
                  aria-describedby={statusId}
                  type="number" step="any" className="h-11 px-2" value={dimension.text}
                  onFocus={() => setActive(index)}
                  onChange={event => {
                    const vertices = [...sketch.vertices];
                    const next: [Dimension, Dimension] = [...point];
                    next[axis] = { ...dimension, text: event.target.value };
                    vertices[index] = next;
                    onChange({ ...sketch, vertices });
                  }} />
              </label>
            ))}
            <Button type="button" variant="ghost" size="sm" className="min-h-11 px-2"
              aria-label={`Remove vertex ${index + 1}`} disabled={sketch.vertices.length <= 3} onClick={() => {
                pendingFocus.current = Math.min(index, sketch.vertices.length - 2);
                onChange({ ...sketch, closed: false, vertices: sketch.vertices.filter((_, i) => i !== index) });
              }}>Remove</Button>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" className="min-h-11" disabled={sketch.vertices.length >= 64}
          onClick={() => {
            pendingFocus.current = sketch.vertices.length;
            const empty = { original: 0, text: "" };
            onChange({ ...sketch, closed: false, vertices: [...sketch.vertices, [empty, empty]] });
          }}>Add vertex</Button>
        <Button type="button" variant="outline" size="sm" className="min-h-11"
          onClick={() => onChange({ ...sketch, closed: !sketch.closed })}>
          {sketch.closed ? "Open profile" : "Close profile"}
        </Button>
      </div>
      <details className="rounded border px-2">
        <summary className="min-h-11 cursor-pointer py-3">Extrusion and pockets</summary>
        <div className="space-y-2 pb-2">
          {field("Extrusion (mm)", sketch.extrusion, extrusion => onChange({ ...sketch, extrusion }))}
          {sketch.base.pockets.map((pocket, index) => (
            <div key={pocket.id}>
              {field(`Pocket ${pocket.id} depth (mm)`, sketch.pockets[index], depth =>
                onChange({ ...sketch, pockets: sketch.pockets.map((current, i) => i === index ? depth : current) }))}
            </div>
          ))}
        </div>
      </details>
    </section>
  );
}
