import { cn } from "@/lib/utils";

export type CommentPinState = "open" | "selected" | "off-stop" | "resolved" | "failed";

/**
 * A review comment pin. Mint = open, dashed amber = off the current stop,
 * grey = resolved, red ! = the post failed (the text is kept by the caller).
 */
export function CommentPin({
  number,
  state = "open",
  onOpen,
}: {
  number: number;
  state?: CommentPinState;
  onOpen?: () => void;
}) {
  const label =
    state === "failed" ? "post failed" : state === "resolved" ? "resolved" : state === "off-stop" ? "off the current stop" : state === "selected" ? "thread open" : "open";
  return (
    <button
      type="button"
      data-state={state}
      aria-label={`Comment ${number}, ${label}`}
      aria-pressed={state === "selected"}
      onClick={onOpen}
      className={cn(
        "inline-flex h-5 w-5 items-center justify-center rounded-full border font-mono text-[10.5px] hover:ring-2 hover:ring-primary/40",
        state === "open" && "border-primary bg-primary text-primary-foreground",
        state === "selected" && "border-primary bg-primary text-primary-foreground ring-2 ring-primary/60",
        state === "off-stop" && "border-dashed border-amber-400 text-amber-400",
        state === "resolved" && "border-muted-foreground text-muted-foreground",
        state === "failed" && "border-destructive text-destructive",
      )}
    >
      {state === "failed" ? "!" : number}
    </button>
  );
}
