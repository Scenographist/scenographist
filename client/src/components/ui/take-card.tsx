import { cn } from "@/lib/utils";
import { StatusLabel } from "./status-label";

export type TakeCardState = "default" | "selected" | "approved" | "current" | "failed" | "restoring";

/**
 * A take card for the Takes panel. Thumbnails come from one fixed camera; with
 * none the frame stays empty rather than showing a stand-in render.
 */
export function TakeCard({
  number,
  note,
  state = "default",
  thumbnailUrl,
  error,
  onOpen,
}: {
  number: number;
  note: string;
  state?: TakeCardState;
  thumbnailUrl?: string;
  error?: string;
  onOpen?: () => void;
}) {
  return (
    <button
      type="button"
      data-state={state}
      aria-pressed={state === "selected"}
      aria-busy={state === "restoring"}
      onClick={onOpen}
      className={cn(
        "flex w-44 flex-col gap-1 rounded-sm border p-1.5 text-left font-mono text-[11px] hover:bg-accent",
        state === "selected" && "border-primary bg-primary/10",
        state === "failed" && "border-destructive",
      )}
    >
      <span className="block aspect-video w-full overflow-hidden rounded-sm bg-muted">
        {thumbnailUrl && <img src={thumbnailUrl} alt="" className="h-full w-full object-cover" />}
      </span>
      <span className="flex items-center gap-1.5">
        <span className="text-foreground">Take {number}</span>
        {state === "approved" && <StatusLabel>Approved</StatusLabel>}
        {state === "current" && <StatusLabel>Current</StatusLabel>}
      </span>
      <span className="truncate text-muted-foreground">{note}</span>
      {state === "current" && <span className="text-muted-foreground">Restore off · already current</span>}
      {state === "restoring" && <span role="status" className="text-muted-foreground">Restoring…</span>}
      {state === "failed" && <span role="alert" className="text-destructive">{error ?? "Action failed · retry"}</span>}
    </button>
  );
}

export function TakeEmpty() {
  return <p className="font-mono text-xs text-muted-foreground">One take · save one with ⌘S</p>;
}
