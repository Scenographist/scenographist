import { useState } from "react";
import type { ReviewStop, ReviewStopCarry } from "@shared/review-stops";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

/**
 * #138: a thread's journey stop, as numbered in the comment's own take, and
 * where that stop is in the latest take (matched by its stable id).
 */
export function StopLabel({ stop }: { stop: ReviewStopCarry }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1" data-testid="stop-label">
      <span className="font-medium">
        Stop {stop.number} · {stop.zoneName}
      </span>
      {stop.removed ? (
        <span className="text-[11px] font-mono text-amber-600">removed in latest take</span>
      ) : stop.moved ? (
        <span className="text-[11px] font-mono text-muted-foreground">now stop {stop.latestNumber}</span>
      ) : null}
    </span>
  );
}

/** Plain text of the same label, for lists that are not rich. */
export const stopText = (stop: ReviewStopCarry) =>
  `Stop ${stop.number} · ${stop.zoneName}${stop.removed ? " · removed in latest take" : stop.moved ? ` · now stop ${stop.latestNumber}` : ""}`;

/** A keyboard-first way to comment on a journey stop of the take. */
export function StopComment({
  stops,
  disabled,
  onPost,
  selectedId,
  onSelect,
}: {
  stops: ReviewStop[];
  disabled: boolean;
  onPost: (stopId: string, body: string) => Promise<void>;
  selectedId?: string | null;
  onSelect?: (id: string) => void;
}) {
  const [choice, setChoice] = useState("");
  const [body, setBody] = useState("");
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState(false);
  if (stops.length === 0) return null;
  const wanted = selectedId ?? choice;
  const chosen = stops.some((s) => s.id === wanted) ? wanted : stops[0].id;
  const multiRoute = new Set(stops.map((s) => s.routeId)).size > 1;
  return (
    <form
      className="space-y-2"
      aria-label="Comment on a journey stop"
      onSubmit={async (e) => {
        e.preventDefault();
        if (working || disabled || !body.trim()) return;
        setWorking(true);
        try {
          await onPost(chosen, body.trim());
          setBody("");
          setFailed(false);
        } catch {
          // The parent shows the error; the text stays for a retry.
          setFailed(true);
        } finally {
          setWorking(false);
        }
      }}
    >
      <select
        aria-label="Journey stop to comment on"
        disabled={disabled || working}
        className="h-9 w-full min-w-0 border bg-background rounded px-2 text-sm"
        value={chosen}
        onChange={(e) => {setChoice(e.target.value);onSelect?.(e.target.value);}}
      >
        {stops.map((s) => (
          <option key={`${s.routeId}:${s.id}`} value={s.id}>
            {multiRoute ? `${s.routeName} · ` : ""}Stop {s.number} · {s.zoneName}
          </option>
        ))}
      </select>
      <Textarea
        value={body}
        onChange={(e) => setBody(e.target.value)}
        aria-label="Comment on journey stop"
        placeholder="What should change at this stop?"
        disabled={working}
      />
      <Button size="sm" variant="outline" disabled={disabled || working || !body.trim()}>
        {working ? "Posting…" : failed ? "Retry" : "Comment on stop"}
      </Button>
    </form>
  );
}
