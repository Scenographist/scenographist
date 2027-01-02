import { useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";

export type Region = { left: number; top: number; right: number; bottom: number };

const percent = (value: number) => `${Math.round(value * 100)}%`;
export const inWords = (r: Region) =>
  `${percent(r.left)} to ${percent(r.right)} from the left, ${percent(r.top)} to ${percent(r.bottom)} from the top`;

/** The marked area. Dashed outside, solid inside, so it reads on any picture without relying on colour. */
export const Mark = ({ region }: { region: Region }) => (
  <span aria-hidden="true" data-testid="source-mark" className="absolute border-2 border-primary outline-dashed outline-2 outline-background"
    style={{ left: `${region.left * 100}%`, top: `${region.top * 100}%`,
      width: `${(region.right - region.left) * 100}%`, height: `${(region.bottom - region.top) * 100}%` }} />
);

/** Classes of the picture or page inside a sheet, fitted or enlarged. */
export const sheetSize = (near: boolean) => `block ${near ? "w-full max-w-none" : "max-h-[64dvh] max-w-full"}`;

/** Shorter than this, in pixels, is a press and not a drag. */
const MIN_DRAG = 4;

/** Catches a drag over the original. It is there only while a place is being marked, so scrolling works as usual otherwise. */
function MarkLayer({ onMark }: { onMark: (region: Region) => void }) {
  const [box, setBox] = useState<Region | null>(null);
  const start = useRef<{ x: number; y: number }>();
  const at = (event: PointerEvent<HTMLDivElement>) => {
    const frame = event.currentTarget.getBoundingClientRect();
    // To a tenth of a percent, as the typed fields show it.
    const part = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 1000) / 1000;
    return { x: part((event.clientX - frame.left) / frame.width), y: part((event.clientY - frame.top) / frame.height) };
  };
  const upTo = (event: PointerEvent<HTMLDivElement>): Region => {
    const a = start.current!, b = at(event);
    return { left: Math.min(a.x, b.x), top: Math.min(a.y, b.y), right: Math.max(a.x, b.x), bottom: Math.max(a.y, b.y) };
  };
  const drop = () => { start.current = undefined; setBox(null); };
  return (
    // Hidden from screen readers: the typed percentages do the same.
    <div aria-hidden="true" data-testid="mark-layer" className="absolute inset-0 z-10 cursor-crosshair touch-none"
      onPointerDown={event => {
        if (event.button !== 0 || !event.isPrimary) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        start.current = at(event);
      }}
      onPointerMove={event => { if (start.current) setBox(upTo(event)); }}
      onPointerUp={event => {
        if (!start.current) return;
        const made = upTo(event), { width, height } = event.currentTarget.getBoundingClientRect();
        drop();
        if ((made.right - made.left) * width >= MIN_DRAG && (made.bottom - made.top) * height >= MIN_DRAG) onMark(made);
      }}
      onPointerCancel={drop}>
      {box && <Mark region={box} />}
    </div>
  );
}

/** The frame an original is shown in. `drawn` changes when what it holds changes size. */
export function Sheet({ label, near, region, drawn, onMark, children }: {
  label: string;
  near: boolean;
  /** Absent while the marked place is not on show. */
  region?: Region;
  drawn: unknown;
  /** Takes a place marked by dragging. Absent while nothing is being marked. */
  onMark?: (region: Region) => void;
  children: ReactNode;
}) {
  const frame = useRef<HTMLDivElement>(null), dragged = useRef(false);
  // Enlarged, the picture is wider than its frame: bring the marked area to the middle.
  useLayoutEffect(() => {
    const el = frame.current;
    // A place just dragged is in view already, so the picture stays where it is.
    if (!el || dragged.current) return;
    el.scrollLeft = region ? (region.left + region.right) / 2 * el.scrollWidth - el.clientWidth / 2 : 0;
    el.scrollTop = region ? (region.top + region.bottom) / 2 * el.scrollHeight - el.clientHeight / 2 : 0;
  }, [near, region, drawn]);
  useLayoutEffect(() => { dragged.current = false; });
  return (
    // Focusable, so the arrow keys move an enlarged picture.
    <div ref={frame} tabIndex={0} role="region" aria-label={label}
      className="max-h-[66dvh] overflow-auto border bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
      <div className={`relative ${near ? "w-[max(1200px,200%)]" : "mx-auto w-fit max-w-full"}`}>
        {children}
        {region && <Mark region={region} />}
        {onMark && <MarkLayer onMark={made => { dragged.current = true; onMark(made); }} />}
      </div>
    </div>
  );
}
