import { cn } from "@/lib/utils";

export type CandidateState = "default" | "selected" | "chosen" | "gated" | "failed" | "generating";

/**
 * A Dress candidate tile (A–D). Candidates are sample renders: the tile always
 * says so. A gated tile has no verified price and cannot be generated.
 */
export function CandidateTile({
  letter,
  state = "default",
  imageUrl,
  onPick,
}: {
  letter: string;
  state?: CandidateState;
  imageUrl?: string;
  onPick?: () => void;
}) {
  const caption =
    state === "chosen" ? "chosen" : state === "gated" ? "gated · price unavailable" : state === "failed" ? "failed" : state === "generating" ? "generating" : "sample";
  return (
    <button
      type="button"
      data-state={state}
      aria-pressed={state === "selected" || state === "chosen"}
      aria-busy={state === "generating"}
      disabled={state === "gated" || state === "generating"}
      onClick={onPick}
      className={cn(
        "flex w-20 flex-col overflow-hidden rounded-sm border text-left font-mono text-[11px] hover:bg-accent disabled:cursor-not-allowed",
        (state === "selected" || state === "chosen") && "border-primary",
        state === "gated" && "border-dashed opacity-60",
        state === "failed" && "border-destructive",
      )}
    >
      <span className={cn("block aspect-square w-full bg-muted", state === "generating" && "animate-pulse")}>
        {imageUrl && state !== "generating" && <img src={imageUrl} alt="" className="h-full w-full object-cover" />}
      </span>
      <span className={cn("px-1 py-0.5", state === "failed" ? "text-destructive" : state === "chosen" ? "text-primary" : "text-muted-foreground")}>
        {letter} · {caption}
      </span>
    </button>
  );
}

export function CandidateEmpty({ reason = "price unavailable" }: { reason?: string }) {
  return <p className="font-mono text-xs text-muted-foreground">No candidates · {reason}</p>;
}
