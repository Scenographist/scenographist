import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { relativeTime } from "@/lib/relative-time";
import type { ReviewCueAnchor } from "@shared/playback/review-pin";
import { sceneReviewersKey, type SceneReviewer } from "@/hooks/use-scene";
import { iso, OwnerThread, type OwnerThreadData } from "./owner-thread";

interface OwnerReview {
  decisions: { id: string; decision: "approved" | "changes_requested"; note: string | null; reviewerName: string; createdAt: string }[];
  threads: OwnerThreadData[];
}

/**
 * The owner's view of a scene's review (#163): decisions with decider, time and
 * note, and threads with their out-of-date flag, from GET /api/scenes/:id/review.
 * The owner answers and resolves them here (#1090).
 * The dashboard's "Open review" opens Studio's share sheet on this section.
 */
export function ReviewSummary({ sceneId, focus, onOpenPlayback }: { sceneId: string; focus?: boolean; onOpenPlayback?: (at: ReviewCueAnchor) => void }) {
  // Refetch each time the section mounts: the app default (staleTime Infinity)
  // would keep showing decisions from the first open until a reload.
  const review = useQuery<OwnerReview>({ queryKey: [`/api/scenes/${sceneId}/review`], staleTime: 0 });
  const { data: present = [] } = useQuery<SceneReviewer[]>({ queryKey: sceneReviewersKey(sceneId), enabled: false });
  const heading = useRef<HTMLHeadingElement>(null),
    focused = useRef(false);
  useEffect(() => {
    // Once per mount, so a background refetch does not pull focus back.
    if (focus && review.data && !focused.current) {
      focused.current = true;
      heading.current?.focus();
    }
  }, [focus, review.data]);
  const open = review.data?.threads.filter((t) => !t.resolvedAt) ?? [];
  const resolved = (review.data?.threads.length ?? 0) - open.length;
  const [showResolved, setShowResolved] = useState(false);
  const shown = showResolved ? review.data?.threads ?? [] : open;
  const outOfDate = open.filter((t) => t.outOfDate).length;
  return (
    <section className="space-y-2" aria-labelledby="owner-review-title" data-testid="review-summary">
      <h3 id="owner-review-title" ref={heading} tabIndex={-1} className="text-sm font-medium outline-none">
        Review
      </h3>
      {present.length > 0 && <p className="text-xs text-muted-foreground" data-testid="reviewers-present">Reviewing now: {present.map((r) => r.name).join(", ")}</p>}
      {review.isLoading && <p className="text-sm text-muted-foreground">Loading review…</p>}
      {review.error && (
        <p role="alert" className="text-sm">
          Could not load the review.{" "}
          <Button variant="outline" size="sm" onClick={() => void review.refetch()}>
            Retry review
          </Button>
        </p>
      )}
      {review.data && review.data.decisions.length === 0 && review.data.threads.length === 0 && (
        <p className="text-sm text-muted-foreground">No decisions or comments yet.</p>
      )}
      {review.data && review.data.decisions.length > 0 && (
        <ul className="divide-y border rounded" aria-label="Decisions">
          {review.data.decisions.map((d) => (
            <li key={d.id} className="p-2 text-sm space-y-0.5" data-testid="review-decision">
              <p className="font-medium">
                {d.decision === "approved" ? "Approved" : "Changes requested"} · {d.reviewerName}
                <span className="text-xs text-muted-foreground font-mono">
                  {" · "}
                  <time dateTime={iso(d.createdAt)} title={new Date(iso(d.createdAt)).toLocaleString()}>
                    {relativeTime(iso(d.createdAt))}
                  </time>
                </span>
              </p>
              {d.note && <p className="text-xs text-muted-foreground break-words">{d.note}</p>}
            </li>
          ))}
        </ul>
      )}
      {review.data && review.data.threads.length > 0 && (
        <>
          <p className="text-xs font-mono text-muted-foreground" data-testid="review-pin-counts">
            {open.length} open · {outOfDate} out of date{resolved ? ` · ${resolved} resolved` : ""}
          </p>
          {resolved > 0 && (
            <Button size="sm" variant="outline" className="min-h-11" aria-pressed={showResolved} onClick={() => setShowResolved((v) => !v)}>Show resolved</Button>
          )}
          <ul className="divide-y border rounded" aria-label={showResolved ? "All comments" : "Open pins"}>
            {shown.map((t) => <OwnerThread key={t.id} sceneId={sceneId} thread={t} onOpenPlayback={onOpenPlayback} />)}
          </ul>
        </>
      )}
    </section>
  );
}
