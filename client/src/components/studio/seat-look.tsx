/**
 * The open scene from one of its own seats, or from a place in its standing area. A camera only: nothing is edited
 * or saved, and leaving gives back the view, the selection and the focus from before. The seats and the camera are
 * those of the Sightlines panel.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { Scene } from "@shared/scene";
import { stageSettings } from "@shared/lens/stage/schema";
import { seatName, stageCentre, type Seat } from "@shared/lens/stage/sightlines";
import { Button } from "@/components/ui/button";
import { toast } from "@/hooks/use-toast";
import { focusFirstOf, nothingFocused, onceFocusReturned } from "@/lib/return-focus";
import { seatView } from "@/lib/seat-view";
import { formatLength, useDisplayUnits } from "@/lib/units";
import { cn } from "@/lib/utils";
import { viewportBridge, type ViewOverride } from "./viewport-bridge";

/** Rows as the seats were made: section by section, each from the front to the back. */
function rowsOf(seats: Seat[]) {
  const rows = new Map<string, Seat[]>();
  for (const seat of seats) {
    const key = `${seat.blockId}|${seat.row}`, row = rows.get(key);
    if (row) row.push(seat); else rows.set(key, [seat]);
  }
  return Array.from(rows.values());
}
const middle = <T,>(list: T[]) => list[Math.floor((list.length - 1) / 2)];
const apart = (a: Seat, b: Seat) => Math.hypot(a.eye.x - b.eye.x, a.eye.z - b.eye.z);

/** The view switch of the Studio. */
const SWITCH = '[role="group"][aria-label="View"]';

/** Goes to the Sightlines tab once its row is there. A tab opens when it takes the focus. */
export function showSightlines(tries = 30) {
  requestAnimationFrame(() => {
    const tab = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="stage-light-panel"] [role="tab"]')).find((t) => t.textContent === "Sightlines");
    tab?.focus();
    if (tries && (!tab || document.activeElement !== tab)) showSightlines(tries - 1);
  });
}

export function SeatLook({ scene, seats, mobile, below, hidden, back, onLeave, onEnd, onSightlines, announce }: {
  scene: Scene;
  seats: Seat[];
  mobile: boolean;
  /** Under the scene rather than on it: large text on a phone. */
  below: boolean;
  /** A phone's sheet has the room. The view stays. */
  hidden: boolean;
  /** The view it goes back to. */
  back: string;
  /** The person leaves: said by the Studio. */
  onLeave: () => void;
  /** It ended by itself. */
  onEnd: () => void;
  /** Only where the scene has that panel. */
  onSightlines?: () => void;
  announce: (text: string) => void;
}) {
  useDisplayUnits();
  const [seat, setSeat] = useState(() => middle(middle(rowsOf(seats).filter((row) => row[0].blockId === seats[0].blockId))));
  const [first] = useState(() => JSON.stringify(seats));
  const changed = useMemo(() => JSON.stringify(seats) !== first, [seats, first]);
  const rows = useMemo(() => rowsOf(seats), [seats]);
  const centre = stageCentre(stageSettings(scene));
  const row = rows.findIndex((r) => r[0].blockId === seat.blockId && r[0].row === seat.row), at = rows[row]?.findIndex((s) => s.number === seat.number) ?? -1;
  const nearest = (r?: Seat[]) => r?.reduce((best, s) => (apart(s, seat) < apart(best, seat) ? s : best));
  const who = seat.standing ? "person" : "seat";
  const ways = [
    { key: "ArrowLeft", glyph: "←", label: `Previous ${who}`, to: rows[row]?.[at - 1] },
    { key: "ArrowRight", glyph: "→", label: `Next ${who}`, to: rows[row]?.[at + 1] },
    { key: "ArrowUp", glyph: "↑", label: "Previous row", to: nearest(rows[row - 1]) },
    { key: "ArrowDown", glyph: "↓", label: "Next row", to: nearest(rows[row + 1]) },
  ];
  // The number of the Sightlines panel: from the scene's floor, so a raised row counts in it.
  const place = (s: Seat) => `Section ${s.section}, ${seatName(s)} · eye ${formatLength(s.eye.y, undefined, 2)} above the scene floor`;
  const go = (to?: Seat) => {
    if (!to) return;
    setSeat(to);
    announce(`${place(to)}.`);
  };
  const onArrow = (event: globalThis.KeyboardEvent) => {
    const way = ways.find((w) => w.key === event.key), at = event.target as Element, root = panel.current;
    if (!way || hidden || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (!nothingFocused() && !root?.contains(at) && !at.matches?.(`[aria-label="Scene viewport"], ${SWITCH} *`)) return;
    event.preventDefault();
    go(way.to);
  };
  const live = useRef({ onLeave, onEnd, onArrow });
  live.current = { onLeave, onEnd, onArrow };
  // What a panel had set before, under a seat shown from Ask too.
  const [found] = useState<ViewOverride | null>(() => { const view = viewportBridge.get().view; return view?.leave ? view.before ?? null : view; }), before = useRef(found);
  const mine = useRef<ViewOverride | null>(null), panel = useRef<HTMLDivElement>(null), leaveButton = useRef<HTMLButtonElement>(null);
  const [opener] = useState(() => document.activeElement as HTMLElement | null);

  useEffect(() => {
    // The panel here has its name, so the scene does not write it a second time.
    mine.current = { ...seatView(seat, centre), label: undefined, restore: true, leave: () => live.current.onLeave(), before: before.current };
    viewportBridge.setView(mine.current);
  }, [seat, centre.x, centre.y, centre.z]);
  useEffect(() => {
    const stop = viewportBridge.subscribe(() => {
      const now = viewportBridge.get().view;
      if (now === mine.current) return;
      if (!now) {
        // The panel only let go of its own view, as Sightlines does at every edit: that view is gone, this one stays.
        before.current = null;
        mine.current = { ...mine.current!, before: null };
        return viewportBridge.setView(mine.current);
      }
      // Something else has the camera. If that was to come back here, it goes back to what was before.
      if (now.before && now.before === mine.current) now.before = before.current;
      announce("Left the seat.");
      live.current.onEnd();
    });
    announce(`From a seat: ${place(seat)}. A view of the design, not a measurement on site. Arrow keys change the seat, Escape leaves.`);
    const views = document.querySelector(SWITCH), waiting = onceFocusReturned(() => leaveButton.current?.focus({ preventScroll: true }));
    // Also from the scene and the switch, where a click or a press leaves the focus. A field or another panel keeps its arrows.
    const arrows = (event: globalThis.KeyboardEvent) => live.current.onArrow(event);
    window.addEventListener("keydown", arrows);
    return () => {
      stop();
      window.removeEventListener("keydown", arrows);
      waiting();
      if (viewportBridge.get().view === mine.current) viewportBridge.setView(before.current);
      requestAnimationFrame(() => { if (nothingFocused()) focusFirstOf([opener, views?.querySelector<HTMLElement>('[aria-pressed="true"]')]); });
    };
  }, []);
  // The place may have moved or gone. The message is its own announcement.
  useEffect(() => {
    if (!changed) return;
    toast({ title: "You left the seat", description: `${seats.length ? "The seating was changed" : "The seating was removed"}. ${back} is as you left it.` });
    onEnd();
  }, [changed]);

  return (
    <div ref={panel} role="group" aria-label="View from a seat" data-testid="seat-panel" hidden={hidden}
      className={cn("flex-wrap items-center gap-1 bg-background/95", !hidden && "flex",
        // Low enough on a small phone that the middle of the view, which is the stage, stays in sight.
        mobile ? "gap-y-0.5 p-1.5 text-[11px] leading-4" : "p-2 text-xs", below ? "border-t" : "absolute inset-x-2 bottom-2 z-20 mx-auto max-h-[calc(100%-1rem)] w-fit max-w-2xl overflow-y-auto rounded-md border")}
      onKeyDown={(event: KeyboardEvent) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onLeave();
      }}>
      {/* On a phone on its side the two run on as one text: a long name of a section then adds no line over the view. */}
      <p className={cn("contents", mobile && "landscape:block landscape:basis-full")}>
        <span data-testid="seat-place" className="basis-full">{place(seat)}</span>
        {mobile && <span className="hidden landscape:inline">. </span>}
        <span className="order-last flex-1 basis-52 text-muted-foreground">A view of the design, not a measurement on site.</span>
      </p>
      {ways.map(({ key, glyph, label, to }) => (
        // At the end of a row the button keeps the focus.
        <Button key={key} size="sm" type="button" variant="outline" className="min-h-11 min-w-11 px-2" aria-label={label} aria-keyshortcuts={key} aria-disabled={!to || undefined} onClick={() => go(to)}>
          <span aria-hidden>{glyph}</span>{!mobile && <span>{label}</span>}
        </Button>
      ))}
      {onSightlines && <Button size="sm" type="button" variant="ghost" className="min-h-11 px-2" onClick={onSightlines}>Sightlines</Button>}
      <Button ref={leaveButton} size="sm" type="button" className="min-h-11 px-2" aria-label="Leave seat" aria-keyshortcuts="Escape" onClick={onLeave}>{mobile ? "Leave" : "Leave seat"}</Button>
    </div>
  );
}
