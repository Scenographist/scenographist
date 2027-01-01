import { useEffect, useState } from "react";
import type { ReviewStop, ReviewStopCarry } from "@shared/review-stops";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useSubmissionKey } from "./submission-key";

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
  onWriting,
  author = "",
}: {
  stops: ReviewStop[];
  disabled: boolean;
  /** The reviewer's name as it will be sent; the Worker compares it on a retry. */
  author?: string;
  /** `key` is the submission's Idempotency-Key (#138). */
  onPost: (stopId: string, body: string, key: string) => Promise<void>;
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  /** Whether the form holds unsent text. */
  onWriting?: (writing: boolean) => void;
}) {
  const [choice, setChoice] = useState("");
  const [body, setBody] = useState("");
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState(false);
  // #138: the stop a submission was made for, held while it is posting or after
  // it was refused, so moving the walkthrough cannot retarget the unsent text.
  // Only this form's own stop control changes it; clearing the text releases it.
  const [held, setHeld] = useState<string | null>(null);
  const submission = useSubmissionKey();
  const writing = !!body.trim();
  useEffect(() => {
    onWriting?.(writing);
    // A phone's drawer takes the form, and its text, away when it closes.
    return () => onWriting?.(false);
  }, [writing, onWriting]);
  if (stops.length === 0) return null;
  const valid = (id: string | null | undefined): id is string => !!id && stops.some((s) => s.id === id);
  const wanted = valid(held) ? held : (selectedId ?? choice);
  const chosen = valid(wanted) ? wanted : stops[0].id;
  const target = stops.find((s) => s.id === chosen)!;
  const targetName = `${multiRouteName(stops, target)}Stop ${target.number} · ${target.zoneName}`;
  return (
    <form
      className="space-y-2"
      aria-label="Comment on a journey stop"
      onSubmit={async (e) => {
        e.preventDefault();
        if (working || disabled || !body.trim()) return;
        const stopId = chosen;
        setHeld(stopId);
        setWorking(true);
        try {
          await onPost(stopId, body.trim(), submission.keyFor(author, stopId, body.trim()));
          submission.release();
          setBody("");
          setFailed(false);
          setHeld(null);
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
        onChange={(e) => {
          setChoice(e.target.value);
          if (held) setHeld(e.target.value); // an explicit retarget of the unsent comment
          onSelect?.(e.target.value);
        }}
      >
        {stops.map((s) => (
          <option key={`${s.routeId}:${s.id}`} value={s.id}>
            {multiRouteName(stops, s)}Stop {s.number} · {s.zoneName}
          </option>
        ))}
      </select>
      <Textarea
        value={body}
        onChange={(e) => {
          setBody(e.target.value);
          if (!e.target.value.trim()) {
            submission.release();
            setHeld(null);
            setFailed(false);
          }
        }}
        aria-label="Comment on journey stop"
        placeholder="What should change at this stop?"
        disabled={working}
      />
      {/* Always mounted, empty when idle: WebKit can skip the first text of a live region
          that was just inserted, so "Posting to…" must arrive as an update (#147 R4). */}
      <p role="status" className="text-xs font-mono text-muted-foreground empty:!mt-0">
        {working ? `Posting to ${targetName}` : failed && held ? `Not posted · Retry posts to ${targetName}` : ""}
      </p>
      <Button size="sm" variant="outline" disabled={disabled || working || !body.trim()}>
        {working ? "Posting…" : failed ? "Retry" : "Comment on stop"}
      </Button>
    </form>
  );
}

/** The route prefix the stop options use when a take has several routes. */
function multiRouteName(stops: ReviewStop[], stop: ReviewStop) {
  return new Set(stops.map((s) => s.routeId)).size > 1 ? `${stop.routeName} · ` : "";
}
