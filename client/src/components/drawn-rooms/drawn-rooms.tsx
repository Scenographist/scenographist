import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { LengthInput } from "@/components/ui/length-input";
import { formatLengthIn, type DisplayUnits } from "@shared/units";
import { DRAWING_SIZE, drawingDocument, type DrawAction } from "@shared/drawing/document";
import { drawnIn, drawnRooms, withDrawnRooms, withoutDrawnRooms, withRoomHeight, type DrawingScale, type RoomDraft } from "@shared/drawing/rooms";

const field = "h-11 sm:h-9 touch:min-h-11";
const select = `block w-full border bg-background px-2 ${field}`;

/** One stroke of the plan, thin: the picture is here only to say which room is which. */
function Stroke({ type, points, endPoint }: DrawAction) {
  const [a] = points, b = endPoint ?? a;
  if (type === "path") return <polyline points={points.map((p) => `${p.x},${p.y}`).join(" ")} />;
  if (type === "line") return <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} />;
  if (type === "circle") return <circle cx={a.x} cy={a.y} r={Math.hypot(b.x - a.x, b.y - a.y)} />;
  return <rect x={Math.min(a.x, b.x)} y={Math.min(a.y, b.y)} width={Math.abs(b.x - a.x)} height={Math.abs(b.y - a.y)} />;
}

/**
 * The rooms of a sketched plan, for the parts list (#1231). Nothing is added
 * until the designer gives one length, a room joins the list only with its
 * height, and all of it can be taken back. No model reads the drawing.
 */
export function DrawnRooms({ sketches, draft, units, disabled = false, onChange }: {
  /** The sketches whose strokes are still at hand. None after a reload: rooms added before stay changeable. */
  sketches: { key: string; name: string; strokes: DrawAction[] }[];
  draft: RoomDraft;
  units: DisplayUnits;
  disabled?: boolean;
  onChange: (next: RoomDraft) => void;
}) {
  const id = useId();
  const [chosen, setChosen] = useState("");
  const sketch = sketches.find(({ key }) => key === chosen) ?? sketches[0], strokes = sketch?.strokes;
  const plan = useMemo(() => {
    const drawing = strokes && drawingDocument(strokes, null);
    return drawing && { drawing, ...drawnRooms(drawing)! };
  }, [strokes]);
  const [room, setRoom] = useState(0), [side, setSide] = useState<DrawingScale["side"]>("width");
  /** The length as typed, so Add can be pressed straight from the field. */
  const [metres, setMetres] = useState<number | null>(null), [given, setGiven] = useState<number | undefined>();
  const added = drawnIn(draft), box = useRef<HTMLElement>(null), refocus = useRef(false);
  // The control that was used can be gone after a change: go on with the next open height, else with the block.
  useLayoutEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    const at = document.activeElement;
    if (at && at !== document.body && at.isConnected) return;
    (box.current?.querySelector<HTMLElement>("input:not(:disabled)") ?? box.current)?.focus();
  });
  // Taken back with no sketch at hand, the block has nothing left to offer but says what it did.
  const [gone, setGone] = useState(false);
  const change = (next: RoomDraft) => { refocus.current = true; onChange(next); };
  const length = (value: number | null) => (value === null ? "not known" : formatLengthIn(value, units));

  const inside = () => {
    if (added.length) {
      const parts = added.filter(({ row }) => row !== null).length, only = parts > 0 && parts === draft.rows.length;
      return <>
        <p>A plan shows no height. Give a room its height, and it joins the parts list as one plain box. A room without a height stays out of the scene.</p>
        <ul className="space-y-2">
          {added.map(({ room: { id: key, label, width, depth }, row }) => (
            <li key={key} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t pt-2">
              <span className="mr-auto">{label} · {length(width.value)} × {length(depth.value)}</span>
              {row === null
                ? <label className="flex items-center gap-2">Height ({units === "imperial" ? "ft & in" : "m"})
                    <LengthInput aria-label={`Height of ${label}`} className={`w-32 ${field}`} placeholder="Not set" units={units} positive max={10000} disabled={disabled}
                      value={undefined} onCommit={(height) => change(withRoomHeight(draft, key, height))} />
                  </label>
                : <span data-testid={`${key}-row`}>Part {row + 1}</span>}
            </li>
          ))}
        </ul>
        {/* A list needs at least one part. */}
        {only && <p id={`${id}-only`}>Add another part first: the list cannot be empty.</p>}
        <Button type="button" variant="outline" className={`${field} whitespace-normal leading-tight`} disabled={disabled || only} aria-describedby={only ? `${id}-only` : undefined} onClick={() => { setGone(true); change(withoutDrawnRooms(draft)); }}>
          {parts ? `Take back these rooms and their ${parts === 1 ? "part" : `${parts} parts`}` : "Take back these rooms"}
        </Button>
      </>;
    }
    if (!plan) return <p>The rooms are taken back.</p>;
    const { rooms, unread, drawing } = plan;
    const choose = sketches.length > 1 && <label className="block">Drawing
      <select className={select} value={sketch.key} disabled={disabled} onChange={(e) => { setChosen(e.target.value); setRoom(0); }}>{sketches.map(({ key, name }) => <option key={key} value={key}>{name}</option>)}</select>
    </label>;
    if (!rooms.length) return <>{choose}<p>No rooms found. A room is a rectangle, or four lines that close at right angles.</p></>;
    const at = Math.min(room, rooms.length - 1);
    let made: ReturnType<typeof withDrawnRooms> | null = null, refusal = "";
    if (metres !== null) try { made = withDrawnRooms(draft.proposal, rooms, { room: at, side, metres }); } catch (e) { refusal = e instanceof Error ? e.message : "These rooms cannot be added"; }
    const sizes = made?.proposal.rooms.slice(-rooms.length);
    return <>
      {choose}
      <p>{rooms.length === 1 ? "One room" : `${rooms.length} rooms`} found{unread ? ` · ${unread} other ${unread === 1 ? "mark is" : "marks are"} left out` : ""}. A drawing has no size of its own, so give the length of one side. The other sides follow from the drawing and stay marked as assumed.</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <svg role="img" aria-label={`The plan, with its rooms numbered 1 to ${rooms.length}`} viewBox={`0 0 ${DRAWING_SIZE.width} ${DRAWING_SIZE.height}`} className="w-full border bg-background">
          <g fill="none" stroke="currentColor" strokeWidth={2} opacity={0.6}>{drawing.actions.filter((a) => !a.erase).map((a, i) => <Stroke key={i} {...a} />)}</g>
          {rooms.map(({ centre }, i) => <text key={i} x={centre.x} y={centre.y} fontSize={36} fill="currentColor" textAnchor="middle" dominantBaseline="central">{i + 1}</text>)}
        </svg>
        <div className="space-y-3">
          {rooms.length > 1 && <label className="block">Room
            <select className={select} value={at} disabled={disabled} onChange={(e) => setRoom(Number(e.target.value))}>{rooms.map((_, i) => <option key={i} value={i}>Room {i + 1}</option>)}</select>
          </label>}
          <label className="block">Side
            <select className={select} value={side} disabled={disabled} onChange={(e) => setSide(e.target.value as typeof side)}>
              <option value="width">Width, across the page</option>
              <option value="depth">Depth, down the page</option>
            </select>
          </label>
          <label className="block">Its real length ({units === "imperial" ? "ft & in" : "m"})
            <LengthInput className={field} placeholder="Not set" units={units} positive max={10000} disabled={disabled} value={given}
              onDraft={(v) => setMetres(v ?? null)} onCommit={(v) => { setGiven(v); setMetres(v); }} onEmpty={() => { setGiven(undefined); setMetres(null); }} />
          </label>
        </div>
      </div>
      {sizes && <ul aria-label="Sizes with this length">{sizes.map((r, i) => <li key={r.id}>Room {i + 1} · {length(r.width.value)} × {length(r.depth.value)}</li>)}</ul>}
      {refusal && <p role="alert" className="text-destructive">{refusal}</p>}
      <Button type="button" className={field} disabled={disabled || !made} onClick={() => made && change({ ...draft, proposal: made.proposal })}>
        {rooms.length === 1 ? "Add this room" : `Add these ${rooms.length} rooms`}
      </Button>
    </>;
  };
  if (!plan && !added.length && !gone) return null;
  return (
    <section ref={box} tabIndex={-1} aria-labelledby={`${id}-title`} className="space-y-3 border p-3 outline-none" data-testid="drawn-rooms">
      <h3 id={`${id}-title`} className="font-medium">Rooms from your drawing</h3>
      {inside()}
    </section>
  );
}
