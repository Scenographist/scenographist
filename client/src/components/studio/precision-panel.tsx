/** Precision: everything the simple Studio does not show on the scene, in one panel beside it. What is about
 * the selection comes first, then one row open at a time, then the ways into the full workspace. */
import { forwardRef, useLayoutEffect, useRef, type ReactNode } from "react";
import { ChevronRight, Search, X } from "lucide-react";
import { openCommands } from "@/components/command-palette";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** The row that is open, or "top" when none is. */
export type PrecisionRow = "site" | "objects" | "fields" | "visitor";
export type PrecisionPlace = "top" | PrecisionRow;
/** A new object for each request, so asking for the row that is open already goes to it. */
export interface PrecisionAt { at: PrecisionPlace }
export interface PrecisionLink { name: string; note?: string; run: () => void }

const ROW = "flex min-h-11 w-full items-center gap-2 border-b text-left hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring";

export const PrecisionPanel = forwardRef<HTMLElement, {
  id: string;
  open: boolean;
  at: PrecisionPlace;
  onAt: (at: PrecisionPlace) => void;
  onClose: () => void;
  /** The selection: its sizes, its place and its lock. */
  selection: ReactNode;
  problem?: { text: string; show?: () => void };
  /** content is asked for a closed row too: some of it keeps what is typed or played. */
  rows: { id: PrecisionRow; name: string; note?: string; content: (open: boolean) => ReactNode }[];
  units: ReactNode;
  links: PrecisionLink[];
  /** Each opens the full workspace, already on the right place. */
  full: PrecisionLink[];
}>(function PrecisionPanel({ id, open, at, onAt, onClose, selection, problem, rows, units, links, full }, ref) {
  // The row that closes above takes the opened one out of view with it.
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = body.current?.querySelector(`[data-precision-row="${at}"]`);
    for (const part of [row?.nextElementSibling, row]) part?.scrollIntoView?.({ block: "nearest" });
  }, [at, open]);
  const link = ({ name, note, run }: PrecisionLink) => (
    <button key={name} type="button" className={ROW} onClick={run}>
      <span className="flex-1">{name}</span>{note && <span aria-hidden className="text-muted-foreground">{note}</span>}
    </button>
  );
  return (
    <aside ref={ref} id={id} hidden={!open} aria-label="Precision" className={cn("w-[340px] shrink-0 flex-col border-l bg-card font-mono text-xs", open && "flex")}>
      <div className="flex shrink-0 items-center gap-2 px-3 pt-2">
        <h2 tabIndex={-1} className="flex-1 font-serif text-lg outline-none">Precision</h2>
        <Button size="sm" type="button" variant="outline" className="min-h-11 min-w-11 px-0" aria-label="Close Precision" onClick={onClose}><X aria-hidden /></Button>
      </div>
      <button type="button" className="mx-3 my-2 flex min-h-11 shrink-0 items-center gap-2 rounded-md border bg-background px-3 text-left text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring" onClick={openCommands}>
        <Search className="h-3.5 w-3.5" aria-hidden /><span className="flex-1">Find a command</span><kbd>⌘K</kbd>
      </button>
      <div ref={body} className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        {selection}
        <div className="mt-3 border-t">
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
          <div className="flex min-h-11 items-center border-b">{units}</div>
        </div>
        <section aria-labelledby={`${id}-full`} className="mt-4">
          <h3 id={`${id}-full`} className="text-muted-foreground">Opens the full workspace</h3>
          {full.map(link)}
        </section>
      </div>
    </aside>
  );
});
