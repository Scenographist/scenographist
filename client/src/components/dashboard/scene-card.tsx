import { Link } from "wouter";
import type { DashboardScene, SceneReviewStatus } from "@shared/schema";
import { formatLength } from "@/lib/units";
import { relativeTime } from "@/lib/relative-time";
import { StatusLabel } from "@/components/ui/status-label";
import { StageBar } from "@/components/ui/stage-bar";
import { ItemMenu } from "@/components/lists/item-menu";

export const decisionLabel = { approved: "Approved", changes_requested: "Changes requested" } as const;

/** Review status (#163): In review, the latest decision, or No review link. */
function ReviewStatus({ review }: { review: SceneReviewStatus }) {
  const label =
    review.state === "in_review"
      ? "In review"
      : review.state === "decided" && review.decision
        ? decisionLabel[review.decision]
        : "No review link";
  return (
    <div className="text-xs space-y-0.5" data-testid="review-status">
      <p className="font-mono text-muted-foreground">
        Review · <span data-testid="review-state">{label}</span>
        {(review.state !== "no_link" || review.openPins > 0) && (
          <span data-testid="review-pins">
            {" · "}
            {review.openPins} open {review.openPins === 1 ? "pin" : "pins"} · {review.outOfDatePins} out of date
          </span>
        )}
      </p>
      {review.decision && review.decidedBy && review.decidedAt && (
        <p className="text-muted-foreground break-words" data-testid="review-decision">
          {decisionLabel[review.decision]} by {review.decidedBy} ·{" "}
          <time dateTime={review.decidedAt} title={new Date(review.decidedAt).toLocaleString()}>
            {relativeTime(review.decidedAt)}
          </time>
          {review.note && <> · “{review.note}”</>}
        </p>
      )}
    </div>
  );
}

/** 44 px on a phone. */
const below = "inline-flex min-h-11 items-center underline underline-offset-4 sm:min-h-0";

/** Takes are named "Take 1" by default, so the word is added only to other names. */
export const takeLabel = (name: string) => (/^take\b/i.test(name) ? name : `take ${name}`);

export function SceneCard({ scene }: { scene: DashboardScene }) {
  const decision = scene.latestReview && scene.latestReview !== "none" ? scene.latestReview : null;
  const review = scene.review;
  const item = { kind: "scene", id: scene.id, title: scene.title } as const;
  const chip = decision && (
    <StatusLabel intent={decision === "approved" ? "neutral" : "warning"} className="shrink-0" data-testid="review-chip">
      {decisionLabel[decision]}
    </StatusLabel>
  );
  const body = (
    <>
      <p className="text-xs font-mono text-muted-foreground">
        <span className="capitalize">{scene.discipline}</span> · {formatLength(scene.footprint.width)} × {formatLength(scene.footprint.depth)} ·{" "}
        {scene.objectCount} {scene.objectCount === 1 ? "object" : "objects"} · {takeLabel(scene.latestTake ?? "—")}
      </p>
      <StageBar stage={scene.stage} />
      <p className="text-xs font-mono text-muted-foreground" data-testid="handoff-formats">
        Handed off · {scene.handoffFormats.length ? scene.handoffFormats.join(" · ") : "—"}
      </p>
    </>
  );
  // Without review status (older server, or no review tables) the whole card
  // is the Studio link, as before.
  if (!review)
    return (
      <div className="relative">
        <Link href={`/studio/${scene.id}`}>
          <article className="border rounded-md p-4 space-y-3 hover:bg-accent transition-colors cursor-pointer" data-testid={`scene-card-${scene.id}`}>
            <div className="flex items-start justify-between gap-2 pr-10">
              <h2 className="font-serif text-lg leading-tight">{scene.title}</h2>
              {chip}
            </div>
            {body}
          </article>
        </Link>
        <div className="absolute right-1 top-1"><ItemMenu item={item} /></div>
      </div>
    );
  // With actions, links cannot nest, so the title is the Studio link.
  return (
    <article className="border rounded-md p-4 space-y-3 hover:bg-accent transition-colors" data-testid={`scene-card-${scene.id}`}>
      <div className="flex items-start justify-between gap-2">
        <h2 className="font-serif text-lg leading-tight">
          <Link href={`/studio/${scene.id}`} className="inline-flex min-h-11 items-center hover:underline underline-offset-4 sm:min-h-0">
            {scene.title}
          </Link>
        </h2>
        <div className="-mr-2 -mt-2 flex items-center gap-1">
          {chip}
          <ItemMenu item={item} />
        </div>
      </div>
      {body}
      <ReviewStatus review={review} />
      <div className="flex flex-wrap gap-3 text-xs">
        {(review.state !== "no_link" || review.openPins > 0) && (
          <Link href={`/studio/${scene.id}?review=1`} className={below}>
            Open review
          </Link>
        )}
        <Link href={`/studio/${scene.id}?share=1`} className={below}>
          Share a take
        </Link>
      </div>
    </article>
  );
}
