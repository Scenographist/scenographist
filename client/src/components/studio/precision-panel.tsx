/** Precision: everything the simple Studio does not show on the scene, in one panel beside it. What is about
 * the selection comes first, then one row open at a time, then the ways into the full workspace. A phone has
 * the same rows in its Scene tools sheet. */
import { forwardRef, useEffect, useRef, type ReactNode, type Ref } from "react";
import { ChevronRight, Search, X } from "lucide-react";
import { openCommands } from "@/components/command-palette";
import { Button } from "@/components/ui/button";
import { scrollWithin } from "@/lib/scroll-within";
import { cn } from "@/lib/utils";

/** The row that is open, or "top" when none is. */
export type PrecisionRow = "site" | "sizes" | "objects" | "fields" | "finish" | "lights" | "visitor";
export type PrecisionPlace = "top" | PrecisionRow;
/** A new object for each request, so asking for the row that is open already goes to it. */
export interface PrecisionAt { at: PrecisionPlace }
export interface PrecisionLink { name: string; note?: string; run: () => void; disabled?: boolean }

/** The panel, or the phone's sheet with the same rows. */
export const PRECISION = 'aside[aria-label="Precision"], [data-testid="guided-sheet"]';
const ROW = "flex min-h-11 w-full items-center gap-2 border-b text-left hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring disabled:text-muted-foreground";

const link = ({ name, note, run, disabled }: PrecisionLink) => (
  <button key={name} type="button" className={ROW} disabled={disabled} onClick={run}>
    <span className="flex-1">{name}</span>{note && <span aria-hidden={!disabled || undefined} className="text-muted-foreground">{note}</span>}
  </button>
);

/** Precision's own frame. Its rows are drawn into the body, so that they go on in a phone's sheet after a turn. */
export const PrecisionPanel = forwardRef<HTMLElement, {
  id: string;
  open: boolean;
  onClose: () => void;
  body: Ref<HTMLDivElement>;
  /** Always in view: the way to the whole workspace. */
  last: PrecisionLink;
  /** Said above it to somebody who has only known the full workspace. */
  moved?: ReactNode;
}>(function PrecisionPanel({ id, open, onClose, body, last, moved }, ref) {
  return (
    // Beside the scene while that leaves it room. Under it, the page scrolls instead of the panel.
    <aside ref={ref} id={id} hidden={!open} aria-label="Precision" className={cn("w-[340px] shrink-0 flex-col border-l bg-card font-mono text-xs [@container_(max-width:819px)]:w-full [@container_(max-width:819px)]:border-l-0 [@container_(max-width:819px)]:border-t", open && "flex")}>
      <div className="flex shrink-0 items-center gap-2 px-3 pt-2">
        <h2 tabIndex={-1} className="flex-1 font-serif text-lg outline-none">Precision</h2>
        <Button size="sm" type="button" variant="outline" className="min-h-11 min-w-11 px-0" aria-label="Close Precision" onClick={onClose}><X aria-hidden /></Button>
      </div>
      <button type="button" className="mx-3 my-2 flex min-h-11 shrink-0 items-center gap-2 rounded-md border bg-background px-3 text-left text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring" onClick={openCommands}>
        <Search className="h-3.5 w-3.5" aria-hidden /><span className="flex-1">Find a command</span><kbd>⌘K</kbd>
      </button>
      <div ref={body} className="min-h-0 flex-1 overflow-y-auto px-3 pb-3 [@container_(max-width:819px)]:overflow-visible" />
      <div className="shrink-0 border-t px-3 [&>button]:border-b-0">
        {moved && <p className="pt-2 text-muted-foreground">{moved}</p>}
        {link(last)}
      </div>
    </aside>
  );
});

export function PrecisionRows({ id, open, placed, at, onAt, selection, problem, rows, units, links, full }: {
  id: string;
  open: boolean;
  /** Drawn where they belong. Before that there is nothing to scroll but the page. */
  placed: boolean;
  at: PrecisionPlace;
  onAt: (at: PrecisionPlace) => void;
  /** The selection: its sizes, its place and its lock. */
  selection?: ReactNode;
  problem?: { text: string; show?: () => void };
  /** content is asked for a closed row too: some of it keeps what is typed or played. */
  rows: { id: PrecisionRow; name: string; note?: string; content: (open: boolean) => ReactNode }[];
  units: ReactNode;
  links: PrecisionLink[];
  /** Each opens the full workspace, already on the right place. */
  full: PrecisionLink[];
}) {
  // The row that closes above takes the opened one out of view with it.
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!placed) return;
    const row = body.current?.querySelector(`[data-precision-row="${at}"]`);
    // Pressed or asked for by somebody, it is worth moving the page for.
    if (row && row === document.activeElement) for (const part of [row.nextElementSibling, row]) part?.scrollIntoView?.({ block: "nearest" });
    else for (const part of [row?.nextElementSibling, row]) if (part) scrollWithin(part, PRECISION);
  }, [at, open, placed]);
  return (
    <div ref={body}>
      {selection}
      <div className={cn("border-t", selection && "mt-3")}>
        {problem && (
          <div data-testid="precision-problem" className="flex min-h-11 items-center gap-2 border-b py-1">
            <p className="flex-1 text-amber-700 dark:text-amber-400">{problem.text}</p>
            {problem.show && <Button size="sm" type="button" variant="ghost" className="min-h-11 text-primary" onClick={problem.show}>Show it</Button>}
          </div>
        )}
        {rows.map((row) => (
          <div key={row.id}>
            <button type="button" className={ROW} data-precision-row={row.id} aria-expanded={at === row.id} aria-controls={`${id}-${row.id}`}
              onClick={() => onAt(at === row.id ? "top" : row.id)}>
              <ChevronRight className={cn("h-3 w-3 shrink-0", at === row.id && "rotate-90")} aria-hidden />
              <span className="flex-1">{row.name}</span>{row.note && <span className="text-muted-foreground">{row.note}</span>}
            </button>
            <div id={`${id}-${row.id}`} hidden={at !== row.id} className="border-b py-2">{row.content(open && at === row.id)}</div>
          </div>
        ))}
        {links.map(link)}
        <div className="flex min-h-11 items-center border-b touch:[&_select]:min-h-11">{units}</div>
      </div>
      <section aria-labelledby={`${id}-full`} className="mt-4">
        <h3 id={`${id}-full`} className="text-muted-foreground">Opens the full workspace</h3>
        {full.map(link)}
      </section>
    </div>
  );
}
