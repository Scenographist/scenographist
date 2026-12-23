/**
 * Sightlines through one display opening, compared across two saved takes (#557).
 * Reads the frozen snapshots and saves nothing.
 */
import { useId, useMemo, useState } from "react";
import type { Scene } from "@shared/scene";
import type { Take } from "@shared/takes";
import { add, footprint, rotate, type Vec3 } from "@shared/lens/geometry";
import {
  columnsReversed, displayPairs, reviewSightlines, startingSetup,
  type DisplayPair, type SightlineReview, type SightlineSetup,
} from "@shared/lens/experience/sightline-review";
import { Button } from "@/components/ui/button";
import { LengthInput } from "@/components/ui/length-input";
import { formatLength as lengthText, formatVolume } from "@/lib/units";

const formatLength = (metres: number) => lengthText(metres, undefined, 2);

type Side = "A" | "B";
type Result = "visible" | "blocked" | "unknown";
const mark: Record<Result, string> = { visible: "●", blocked: "✕", unknown: "?" };
const word: Record<Result, string> = { visible: "Visible", blocked: "Blocked", unknown: "Unknown" };
const rayStyle: Record<Result, { className: string; dash?: string }> = {
  visible: { className: "text-primary" },
  blocked: { className: "text-muted-foreground", dash: "5 3" },
  unknown: { className: "text-foreground", dash: "1 3" },
};
const field = "h-8 w-24 text-xs";
const select = "h-8 max-w-full rounded-sm border bg-background px-1 font-mono text-xs";

function nameIn(scene: Scene, id: string) {
  return scene.objects.find(object => object.id === id)?.name ?? id;
}

/** From above: the display, the eye and every sampled line. */
function SightlinePlan({ review, side, visit, eyeName, snapshot }: {
  review: SightlineReview; side: Side; visit: number; eyeName: string; snapshot: Scene;
}) {
  const title = useId();
  const frame = review.frames[side === "A" ? 0 : 1];
  const rows = review.comparison[side === "A" ? "before" : "after"].visits[visit].results;
  const eye = review.eyes[visit];
  const { width, depth } = frame.size;
  const strip = (x1: number, x2: number) => [[x1, -depth / 2], [x2, -depth / 2], [x2, depth / 2], [x1, depth / 2]]
    .map(([x, z]) => add(frame.position, rotate({ x, y: 0, z }, frame.rotation)));
  const solids = [strip(-width / 2, frame.aperture.left), strip(frame.aperture.right, width / 2)];
  const changed = new Set(review.comparison.changes[visit].targets.map(target => target.id));
  const hits = new Set(rows.map(row => row.firstHit?.id));
  const blockers = snapshot.objects.filter(object => object.id !== frame.id && hits.has(object.id));
  const all = [...solids.flat(), eye, ...review.targets.map(target => target.point)];
  const xs = all.map(p => p.x), zs = all.map(p => p.z);
  const minX = Math.min(...xs) - 0.4, minZ = Math.min(...zs) - 0.4;
  return (
    <svg role="img" aria-labelledby={title} className="h-44 w-full rounded border bg-background"
      viewBox={`${minX} ${minZ} ${Math.max(...xs) - minX + 0.4} ${Math.max(...zs) - minZ + 0.4}`}>
      <title id={title}>{`Plan of Take ${side} from ${eyeName}: solid lines are visible, dashed are blocked, dotted are unknown`}</title>
      {review.targets.map((target, i) => {
        const style = rayStyle[rows[i].result];
        return <line key={target.id} x1={eye.x} y1={eye.z} x2={target.point.x} y2={target.point.z} stroke="currentColor"
          className={style.className} strokeDasharray={style.dash} strokeWidth={changed.has(target.id) ? 3 : 1} vectorEffect="non-scaling-stroke" />;
      })}
      {solids.map((points, i) => <polygon key={i} points={points.map(p => `${p.x},${p.z}`).join(" ")} fill="currentColor"
        stroke="currentColor" className="text-foreground" strokeWidth="2" vectorEffect="non-scaling-stroke" />)}
      {blockers.map(object => <polygon key={object.id} points={footprint(object).map(p => `${p.x},${p.z}`).join(" ")} fill="none"
        stroke="currentColor" className="text-foreground" strokeWidth="2" vectorEffect="non-scaling-stroke" />)}
      <circle cx={eye.x} cy={eye.z} r="0.09" fill="currentColor" className="text-foreground" />
    </svg>
  );
}

/** The target grid as seen from the chosen eye. */
function EyeView({ review, side, visit, setup, scene, pair }: {
  review: SightlineReview; side: Side; visit: number; setup: SightlineSetup; scene: Scene; pair: DisplayPair;
}) {
  const { visits } = setup, { columns, rows } = setup.grid;
  const results = review.comparison[side === "A" ? "before" : "after"].visits[visit].results;
  const changed = new Set(review.comparison.changes[visit].targets.map(target => target.id));
  const order = Array.from({ length: columns }, (_, i) => i);
  if (columnsReversed(scene, pair, setup.grid, visits[visit].eye)) order.reverse();
  return (
    <table className="font-mono text-xs" aria-label={`Targets from ${visits[visit].name}, Take ${side}`}>
      <tbody>
        {Array.from({ length: rows }, (_, row) => (
          <tr key={row}>
            {order.map(column => {
              const { result, targetId } = results[row * columns + column];
              return (
                <td key={targetId} className={`h-8 w-10 border text-center ${changed.has(targetId) ? "outline outline-2 -outline-offset-2 outline-primary" : ""}`}>
                  <span aria-hidden>{mark[result]}{changed.has(targetId) ? "*" : ""}</span>
                  <span className="sr-only">{`${targetId} ${word[result]}${changed.has(targetId) ? ", changed" : ""}`}</span>
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Panel({ a, b, pair }: { a: Snapshot; b: Snapshot; pair: DisplayPair }) {
  const [setup, setSetup] = useState(() => startingSetup(a.snapshot, pair));
  const [visit, setVisit] = useState(0);
  const [side, setSide] = useState<Side>("B");
  const outcome = useMemo(() => {
    try {
      return { review: reviewSightlines(a, b, pair, setup) };
    } catch (failure) {
      return { error: failure instanceof Error ? failure.message : "Sightlines could not be calculated" };
    }
  }, [a, b, pair, setup]);
  const active = setup.visits[visit];
  const moveEye = (axis: keyof Vec3, value: number) => setSetup(old => ({
    ...old, visits: old.visits.map((row, i) => i === visit ? { ...row, eye: { ...row.eye, [axis]: value } } : row),
  }));
  const setGrid = (change: Partial<SightlineSetup["grid"]>) => setSetup(old => ({ ...old, grid: { ...old.grid, ...change } }));
  const { review } = outcome;
  const total = review?.targets.length ?? 0;
  const before = review?.comparison.before.visits[visit], after = review?.comparison.after.visits[visit];
  const changes = review?.comparison.changes[visit].targets ?? [];
  const shown = side === "A" ? before : after, snapshot = side === "A" ? a.snapshot : b.snapshot;
  return (
    <div className="space-y-3">
      <div role="group" aria-label="Visit" className="flex flex-wrap items-center gap-1">
        {setup.visits.map((row, i) => (
          <Button key={row.id} size="sm" variant={visit === i ? "secondary" : "ghost"} aria-pressed={visit === i} onClick={() => setVisit(i)}>
            {row.name}
          </Button>
        ))}
        <label className="inline-flex items-center gap-1">
          Intent
          <select className={select} value={active.intent} onChange={e => {
            const intent = e.target.value as "reveal" | "conceal";
            setSetup(old => ({ ...old, visits: old.visits.map((row, i) => i === visit ? { ...row, intent } : row) }));
          }}>
            <option value="reveal">Reveal</option>
            <option value="conceal">Conceal</option>
          </select>
        </label>
      </div>
      {outcome.error && <p role="alert">{outcome.error}.</p>}
      {review && before && after && shown && <>
        <p role="status">
          {`${active.name}: ${before.visible}/${total} targets visible in A, ${after.visible}/${total} in B.`}
          {active.intent === "conceal" && after.visible > 0 ? " This visit is meant to conceal the view." : ""}
        </p>
        <div role="group" aria-label="Take shown" className="flex flex-wrap items-center gap-1">
          {(["A", "B"] as const).map(name => (
            <Button key={name} size="sm" variant={side === name ? "secondary" : "ghost"} aria-pressed={side === name} onClick={() => setSide(name)}>
              Show {name}
            </Button>
          ))}
        </div>
        <p className="text-muted-foreground">From above. Changed lines are thicker.</p>
        <SightlinePlan review={review} side={side} visit={visit} eyeName={active.name} snapshot={snapshot} />
        <p className="text-muted-foreground">Targets as seen from the eye. Left is the viewer's left.</p>
        <EyeView review={review} side={side} visit={visit} setup={setup} scene={a.snapshot} pair={pair} />
        <p className="text-muted-foreground">● visible · ✕ blocked · ? unknown · * changed between takes</p>
        <div>
          <h4>Changed targets</h4>
          {changes.length === 0 ? <p className="text-muted-foreground">No target changed for this visit.</p> : (
            <ul aria-label="Changed targets" className="list-disc pl-5">
              {changes.map(change => {
                const point = review.targets.find(target => target.id === change.id)!.point;
                return <li key={change.id}>
                  {`${change.id} at x ${formatLength(point.x)}, y ${formatLength(point.y)}, z ${formatLength(point.z)}: ${word[change.before]} → ${word[change.after]}`}
                </li>;
              })}
            </ul>
          )}
        </div>
        <details>
          <summary className="cursor-pointer">First obstruction for every target in {side}</summary>
          <ul aria-label={`First obstructions in ${side}`} className="list-disc pl-5">
            {shown.results.map(row => (
              <li key={row.targetId}>
                {row.firstHit
                  ? `${row.targetId}: ${word[row.result]} at ${nameIn(snapshot, row.firstHit.id)}, ${formatLength(row.firstHit.distanceM)} from the eye${row.result === "unknown" ? " (shape known only by its bounds)" : ""}`
                  : `${row.targetId}: Visible`}
              </li>
            ))}
          </ul>
        </details>
        <p>{`Display volume ${formatVolume(review.comparison.before.frameVolumeM3)} → ${formatVolume(review.comparison.after.frameVolumeM3)}`}</p>
        <div>
          <h4>Visitor routes, checked separately</h4>
          {review.routes.length === 0 ? <p className="text-muted-foreground">No saved routes in these takes.</p> : (
            <ul aria-label="Visitor routes" className="list-disc pl-5">
              {review.routes.map(route => {
                const say = (row: typeof route.before, scene: Scene) => !row ? "not in this take" : row.blockedBy.length
                  ? `narrowed by ${row.blockedBy.map(id => nameIn(scene, id)).join(", ")}`
                  : `${formatLength(row.targetWidthM)} width clear`;
                return <li key={route.id}>{`${(route.after ?? route.before)!.name}: A ${say(route.before, a.snapshot)}; B ${say(route.after, b.snapshot)}`}</li>;
              })}
            </ul>
          )}
        </div>
      </>}
      <details>
        <summary className="cursor-pointer">Eye and target positions</summary>
        <div className="space-y-2 pt-2">
          <p className="text-muted-foreground">Starting positions are assumptions. They are not saved.</p>
          <div className="flex flex-wrap gap-2">
            {(["x", "y", "z"] as const).map(axis => (
              <label key={axis}>Eye {axis}
                <LengthInput className={field} value={active.eye[axis]} onCommit={value => moveEye(axis, value)} />
              </label>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <label>Distance behind<LengthInput className={field} value={setup.grid.behindM} onCommit={behindM => setGrid({ behindM })} /></label>
            <label>Target width<LengthInput className={field} min={0} value={setup.grid.widthM} onCommit={widthM => setGrid({ widthM })} /></label>
            <label>Target height<LengthInput className={field} min={0} value={setup.grid.heightM} onCommit={heightM => setGrid({ heightM })} /></label>
          </div>
        </div>
      </details>
      <p className="text-muted-foreground">
        Checks only the listed eye and target points. It does not show what a whole audience can see.
      </p>
    </div>
  );
}

type Snapshot = { id: string; snapshot: Scene };

export function SightlineReviewPanel({ a, b }: { a: Take; b: Take }) {
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState("");
  const takes = useMemo(() => a.snapshot && b.snapshot
    ? { a: { id: a.id, snapshot: a.snapshot }, b: { id: b.id, snapshot: b.snapshot } } : null, [a, b]);
  const pairs = useMemo(() => open && takes ? displayPairs(takes.a.snapshot, takes.b.snapshot) : [], [open, takes]);
  if (!takes) return null;
  const pair = pairs.find(row => row.apertureId === choice) ?? pairs[0];
  return (
    <details className="border-t pt-2 text-xs" data-testid="sightline-review" onToggle={e => {
      if (e.target === e.currentTarget) setOpen(e.currentTarget.open);
    }}>
      <summary className="cursor-pointer focus-visible:outline focus-visible:outline-2">Sightlines through an opening</summary>
      {open && <div className="space-y-3 pt-2">
        {!pair ? <p role="status">Both takes need the same wall or box with a window opening in it.</p> : <>
          <label className="flex flex-wrap items-center gap-1">
            Display opening
            <select className={select} value={pair.apertureId} onChange={e => setChoice(e.target.value)}>
              {pairs.map(row => <option key={row.apertureId} value={row.apertureId}>{row.label}</option>)}
            </select>
          </label>
          <Panel key={`${a.id}:${b.id}:${pair.apertureId}`} a={takes.a} b={takes.b} pair={pair} />
        </>}
      </div>}
    </details>
  );
}
