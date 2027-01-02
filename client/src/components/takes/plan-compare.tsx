/**
 * Two states of one scene in plan: outlines in place, the old position dashed,
 * and an arrow with the distance for each piece that moved. View only; the list
 * beside it holds the same differences as text.
 */
import type { Scene, SceneObject } from "@shared/scene";
import { footprint } from "@shared/lens/geometry";
import { LENGTH_TOLERANCE, type TakeDifference } from "@shared/takes";
import { formatLength, useDisplayUnits } from "@/lib/units";

const WIDTH = 680, MAX_HEIGHT = 420, PAD = 28;
/** Beyond this many, names would cover the drawing. */
const NAMED = 8;
/** A label's line, at the larger size a phone shows. */
const LINE = 26, CHAR = 14.5;

/** A world has no outline, and a part is drawn with the piece it belongs to. */
const drawn = (object: SceneObject) => object.kind !== "world" && object.kind !== "part";

function note(d: TakeDifference): string[] {
  if (d.kind === "swapped") return ["model swapped"];
  if (d.kind !== "moved") return [d.kind];
  const { x, y, z } = d.delta!, along = Math.hypot(x, z);
  const { rotation: turn } = d;
  return [
    ...(along >= LENGTH_TOLERANCE ? [formatLength(along, undefined, 2)] : []),
    ...(Math.abs(y) >= LENGTH_TOLERANCE ? [`${y < 0 ? "lowered" : "raised"} ${formatLength(Math.abs(y), undefined, 2)}`] : []),
    ...(turn ? [`turned ${Math.abs(turn.y || turn.x || turn.z).toFixed(1)}°`] : []),
    // Each way less than is listed, together more.
    ...(along < LENGTH_TOLERANCE && Math.abs(y) < LENGTH_TOLERANCE && !turn ? ["moved"] : []),
  ];
}

export function PlanCompare({ a, b, from, to, differences }: {
  a: Scene; b: Scene;
  /** What each side is called: "Take 2", "the scene as it is now". */
  from: string; to: string;
  differences: TakeDifference[];
}) {
  useDisplayUnits();
  const notes = new Map<string, string[]>();
  for (const d of differences) notes.set(d.objectId, [...(notes.get(d.objectId) ?? []), ...note(d)]);
  const before = new Map(a.objects.map((o) => [o.id, o])), after = new Map(b.objects.map((o) => [o.id, o]));
  const changed = Array.from(notes, ([id, words]) => {
    const old = before.get(id), now = after.get(id);
    return { id, words, old, now, piece: (now ?? old)! };
  }).filter(({ piece }) => piece && drawn(piece));
  const still = b.objects.filter((o) => o.visible && drawn(o) && !notes.has(o.id));

  const room = ({ width, depth }: Scene["bounds"]) => [{ x: -width / 2, z: -depth / 2 }, { x: width / 2, z: -depth / 2 }, { x: width / 2, z: depth / 2 }, { x: -width / 2, z: depth / 2 }];
  const all = [...room(a.bounds), ...room(b.bounds), ...still.flatMap(footprint), ...changed.flatMap(({ old, now }) => [...(old ? footprint(old) : []), ...(now ? footprint(now) : [])])];
  const minX = Math.min(...all.map((p) => p.x)), minZ = Math.min(...all.map((p) => p.z));
  const spanX = Math.max(...all.map((p) => p.x)) - minX, spanZ = Math.max(...all.map((p) => p.z)) - minZ;
  const scale = Math.min((WIDTH - PAD * 2) / spanX, (MAX_HEIGHT - PAD * 2) / spanZ);
  const height = spanZ * scale + PAD * 2, left = (WIDTH - spanX * scale) / 2;
  const at = (p: { x: number; z: number }) => ({ x: left + (p.x - minX) * scale, y: PAD + (p.z - minZ) * scale });
  const outline = (points: { x: number; z: number }[]) => points.map(at).map(({ x, y }) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");

  const placed: { x: number; y: number; width: number; rows: number }[] = [];
  const labels = changed.map(({ id, words, piece }) => {
    const parts = [...(changed.length <= NAMED ? [piece.name.length > 24 ? `${piece.name.slice(0, 23)}…` : piece.name] : []), ...words];
    // Goes on to another line where the drawing would cut it off.
    const text = parts.slice(1).reduce((rows, part) => {
      const longer = `${rows[rows.length - 1]} · ${part}`;
      return longer.length * CHAR > WIDTH - 8 ? [...rows, part] : [...rows.slice(0, -1), longer];
    }, [parts[0]]);
    const corners = footprint(piece).map(at), width = Math.max(...text.map((row) => row.length)) * CHAR, below = (text.length - 1) * LINE;
    const centre = (Math.min(...corners.map((p) => p.x)) + Math.max(...corners.map((p) => p.x))) / 2;
    const x = Math.max(width / 2 + 4, Math.min(WIDTH - width / 2 - 4, centre)), top = Math.min(...corners.map((p) => p.y)) - 6 - below;
    // The nearest line above or below that no other label is on.
    const lines = Array.from({ length: 2 * Math.ceil(height / LINE) }, (_, i) => top + (i % 2 ? -1 : 1) * Math.ceil(i / 2) * LINE).filter((y) => y >= LINE && y + below <= height - 4);
    const y = lines.find((line) => placed.every((p) => line >= p.y + p.rows * LINE || p.y >= line + below + LINE || Math.abs(p.x - x) >= (p.width + width) / 2)) ?? Math.max(LINE, top);
    placed.push({ x, y, width, rows: text.length });
    return { id, text, x, y };
  });

  return (
    <figure className="space-y-1" data-testid="plan-compare">
      <svg role="img" aria-label={`Plan from above. ${from} dashed, ${to} solid. The list of differences says the same in words.`}
        viewBox={`0 0 ${WIDTH} ${height.toFixed(1)}`} className="block w-full border bg-background">
        {(a.bounds.width !== b.bounds.width || a.bounds.depth !== b.bounds.depth) && <polygon points={outline(room(a.bounds))} strokeDasharray="4 4" className="fill-none stroke-muted-foreground" />}
        <polygon points={outline(room(b.bounds))} className="fill-muted/30 stroke-muted-foreground" />
        {still.map((o) => <polygon key={o.id} points={outline(footprint(o))} className="fill-none stroke-muted-foreground/60" />)}
        {changed.map(({ id, old, now }) => {
          const start = old && at(old.position), end = now && at(now.position);
          const arrow = start && end && Math.hypot(now!.position.x - old!.position.x, now!.position.z - old!.position.z) >= LENGTH_TOLERANCE;
          return (
            <g key={id} data-change={id} strokeWidth={2}>
              {now && <polygon data-side="after" points={outline(footprint(now))} className="fill-primary/25 stroke-primary" />}
              {old && <polygon data-side="before" points={outline(footprint(old))} strokeDasharray="7 5" className="fill-none stroke-foreground" />}
              {arrow && (
                <g data-arrow className="fill-none stroke-foreground">
                  <line x1={start.x} y1={start.y} x2={end.x} y2={end.y} />
                  <path d="M-9 -5L0 0L-9 5" transform={`translate(${end.x} ${end.y}) rotate(${(Math.atan2(end.y - start.y, end.x - start.x) * 180) / Math.PI})`} />
                </g>
              )}
            </g>
          );
        })}
        {/* The drawing is half as large on a phone, so its letters are twice the size. */}
        {labels.map(({ id, text, x, y }) => (
          <text key={id} x={x} y={y} textAnchor="middle" strokeWidth={4} paintOrder="stroke" className="fill-foreground stroke-background font-mono text-[13px] max-sm:text-[24px]">
            {text.map((row, i) => <tspan key={i} x={x} dy={i ? "1.08em" : 0}>{row}</tspan>)}
          </text>
        ))}
      </svg>
      <figcaption className="text-xs text-muted-foreground">
        From above, {formatLength(b.bounds.width, undefined, 2)} × {formatLength(b.bounds.depth, undefined, 2)}. Dashed: {from}. Filled: {to}.
        An arrow shows how far a piece moved across the floor. Thin outlines have no listed difference.
        {changed.length > NAMED && " Names are in the list below."}
        {changed.length < notes.size && " Worlds and parts of a model are not drawn; they are in the list."}
      </figcaption>
    </figure>
  );
}
