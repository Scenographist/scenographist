import { useMemo, useState } from "react";
import { cueTick, formatTimecode, orderedCues } from "@shared/playback/authoring";
import type { ReviewCueAnchor } from "@shared/playback/review-pin";
import type { Score } from "@shared/playback/score";
import type { FrameRate } from "@shared/playback/ticks";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useSubmissionKey } from "./submission-key";

type CuePosition = Pick<ReviewCueAnchor, "cueId" | "tick">;

function timeAtRate(tick: number, rate: FrameRate) {
  const fps = rate.den === 1 ? `${rate.num}` : `${rate.num}/${rate.den}`;
  return `${formatTimecode(tick, rate)} at ${fps} fps`;
}

export function CueComment({ score, author, disabled, onPost }: {
  score: Score;
  author: string;
  disabled: boolean;
  onPost: (position: CuePosition, body: string, key: string) => Promise<void>;
}) {
  const cues = useMemo(() => orderedCues(score).filter((cue) => cueTick(cue) <= score.durationTicks), [score]);
  const [cueId, setCueId] = useState("");
  const [body, setBody] = useState("");
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState(false);
  const submission = useSubmissionKey();
  const selected = cues.find((cue) => cue.id === cueId);
  if (!cues.length) return null;

  return (
    <details className="space-y-2">
      <summary className="cursor-pointer text-sm focus-visible:outline">Comment on a cue</summary>
      <form
        className="space-y-2"
        aria-label="Cue comment"
        onSubmit={async (event) => {
          event.preventDefault();
          const text = body.trim();
          if (!selected || !text || disabled || working) return;
          const tick = cueTick(selected);
          setWorking(true);
          try {
            await onPost({ cueId: selected.id, tick }, text, submission.keyFor(author, selected.id, tick, text));
            submission.release();
            setBody("");
            setFailed(false);
          } catch {
            setFailed(true);
          } finally {
            setWorking(false);
          }
        }}
      >
        <select
          aria-label="Cue to comment on"
          className="min-h-11 w-full min-w-0 rounded border bg-background px-2 text-sm"
          value={cueId}
          disabled={working}
          onChange={(event) => { setCueId(event.target.value); setFailed(false); }}
        >
          <option value="">Choose a cue</option>
          {cues.map((cue) => (
            <option key={cue.id} value={cue.id}>
              {cue.label || cue.id} · {cue.trigger.type === "zone-entry" ? "Earliest " : ""}{formatTimecode(cueTick(cue), score.frameRate)}
            </option>
          ))}
        </select>
        <Textarea
          aria-label="Comment on cue"
          value={body}
          disabled={working}
          onChange={(event) => {
            setBody(event.target.value);
            if (!event.target.value.trim()) {
              submission.release();
              setFailed(false);
            }
          }}
        />
        <p role="status" className="text-xs text-muted-foreground empty:!mt-0">
          {working ? "Posting cue comment…" : failed ? "Cue comment not confirmed. Your text is kept for retry." : ""}
        </p>
        <Button size="sm" variant="outline" className="min-h-11" disabled={disabled || working || !selected || !body.trim()}>
          {working ? "Posting…" : failed ? "Retry cue comment" : "Post cue comment"}
        </Button>
      </form>
    </details>
  );
}

export function CueCommentPosition({ anchor, source, comparison }: {
  anchor: ReviewCueAnchor;
  source: Score | null;
  comparison?: Score | null;
}) {
  const cue = source?.cues.find((entry) => entry.id === anchor.cueId);
  return (
    <div className="w-full space-y-1 break-words font-mono text-xs" data-testid="cue-comment-position">
      <p>Cue {cue?.label || anchor.cueId} · {timeAtRate(anchor.tick, anchor.frameRate)}</p>
      {comparison !== undefined && (
        <p data-testid="compared-cue-time">
          {comparison && anchor.tick <= comparison.durationTicks ? (
            <>
              Compared time {timeAtRate(anchor.tick, comparison.frameRate)}.
              {!comparison.cues.some((entry) => entry.id === anchor.cueId) && " Cue absent from compared take."}
            </>
          ) : "This instant is unavailable in the compared take."}
        </p>
      )}
    </div>
  );
}
