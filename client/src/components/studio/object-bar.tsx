/** What a click on an object is for, on the scene itself: its name and state, its size and height from the
 * floor, where it stands, and its lock. Everything else about it is in Precision. */
import type { ReactNode, RefObject } from "react";
import type { SceneObject } from "@shared/scene";
import { Button } from "@/components/ui/button";
import { StatusDot } from "@/components/ui/status-dot";
import { cn } from "@/lib/utils";

const BAR = "max-w-full rounded-md border border-primary px-2 py-1 text-xs", ROW = "flex flex-wrap items-center justify-center gap-x-2 gap-y-1";
// Opaque (#543). The .999 is invisible, and keeps Chromium's software compositor from blanking the canvas
// beside a fully opaque layer.
const SOLID = { backgroundColor: "hsl(var(--card))", opacity: 0.999 };

export function ObjectBar({ object, name, fields, note, noteId, applied, finished, placing, placeKey, fixed, held, placeButton, moreButton, onPlace, onLock, more, onMore }: {
  object: SceneObject;
  name: string;
  /** Its size fields; none for a part or a world, which Precision edits. */
  fields: ReactNode;
  /** What is typed, or why nothing can be changed. */
  note: string;
  noteId: string;
  /** What was saved last, once it is. */
  applied: ReactNode;
  /** A finished result that waits, or was just put in. */
  finished?: ReactNode;
  placing: boolean;
  placeKey: boolean;
  fixed: boolean;
  /** Nothing more can be saved until the sign-in is right. While a save is under way both buttons work: a
   * press that ends a typed size starts one. */
  held: boolean;
  placeButton: RefObject<HTMLButtonElement>;
  moreButton: RefObject<HTMLButtonElement>;
  onPlace: () => void;
  onLock: () => void;
  /** Duplicate, and showing it alone, which a smaller window has in Precision: 60% of it stays clear scene. */
  more?: ReactNode;
  onMore: () => void;
}) {
  // Beside a narrower scene these are one press away, in Precision, and the bar keeps to two rows.
  const wide = "min-h-11 max-[1199px]:hidden";
  return (
    <div role="toolbar" aria-label={name} className={BAR} style={SOLID}>
      <div className={ROW}>
      <span className="flex min-w-0 max-w-full items-center gap-1.5 px-1">
        <span className="line-clamp-2 min-w-0 max-w-56 break-words text-primary" title={name}>{name}</span>
        <StatusDot status={object.status} decorative /><span className="capitalize text-muted-foreground">{object.status}</span>
      </span>
      {fields}
      {fields && <Button ref={placeButton} size="sm" type="button" variant={placing ? "secondary" : "ghost"} className={wide} aria-pressed={placing}
        aria-keyshortcuts={placeKey ? "P" : undefined} disabled={fixed} aria-disabled={held || undefined} onClick={onPlace}>
        Place{placeKey && <kbd className="text-[10px]">P</kbd>}
      </Button>}
      <Button size="sm" type="button" variant={object.locked ? "secondary" : "ghost"} className={wide} aria-pressed={object.locked} aria-disabled={held || undefined} onClick={onLock}>Lock</Button>
      {more && <span className="flex max-[1199px]:hidden max-[1599px]:[&>[aria-pressed]]:hidden">{more}</span>}
      <Button ref={moreButton} size="sm" type="button" variant="ghost" className="min-h-11" onClick={onMore}>More</Button>
      </div>
      {/* As wide as the bar, and no reason for it to grow. Always there: a live region added with its text is often not read. */}
      <p role="status" id={noteId} data-testid="guided-size-note" className={note ? "w-0 min-w-full pb-1 pt-1 text-center" : "sr-only"}>{note}</p>
      {/* What it is given may have nothing to show: then no line and no room for it. */}
      {finished && <div className="w-0 min-w-full border-t pt-1 empty:hidden">{finished}</div>}
      {!note && applied && <div className="w-0 min-w-full pb-1 pt-1 text-center">{applied}</div>}
    </div>
  );
}

export function SeveralBar({ count, moreButton, onClear, more, onMore }: { count: number; moreButton: RefObject<HTMLButtonElement>; onClear: () => void; more?: ReactNode; onMore: () => void }) {
  return (
    <div role="toolbar" aria-label="Several objects" className={cn(BAR, ROW)} style={SOLID}>
      <span className="px-1 text-primary">{count} selected</span>
      <Button size="sm" type="button" variant="ghost" className="min-h-11" onClick={onClear}>Clear</Button>
      {more}
      <Button ref={moreButton} size="sm" type="button" variant="ghost" className="min-h-11" onClick={onMore}>Edit together</Button>
    </div>
  );
}
