import { Link } from "wouter";
import type { DashboardScene } from "@shared/schema";
import { formatLength } from "@/lib/units";
import { StatusLabel } from "@/components/ui/status-label";
import { StageBar } from "@/components/ui/stage-bar";

const decisionLabel = { approved: "Approved", changes_requested: "Changes requested" } as const;
export function SceneCard({ scene }: { scene: DashboardScene }) {
  const decision = scene.latestReview && scene.latestReview !== "none" ? scene.latestReview : null;
  return (
    <Link href={`/studio/${scene.id}`}>
      <article className="border rounded-md p-4 space-y-3 hover:bg-accent transition-colors cursor-pointer" data-testid={`scene-card-${scene.id}`}>
        <div className="flex items-start justify-between gap-2">
          <h2 className="font-serif text-lg leading-tight">{scene.title}</h2>
          {decision && (
            <StatusLabel intent={decision === "approved" ? "neutral" : "warning"} className="shrink-0" data-testid="review-chip">
              {decisionLabel[decision]}
            </StatusLabel>
          )}
        </div>
        <p className="text-xs font-mono text-muted-foreground">
          <span className="capitalize">{scene.discipline}</span> · {formatLength(scene.footprint.width)} × {formatLength(scene.footprint.depth)} ·{" "}
          {scene.objectCount} {scene.objectCount === 1 ? "object" : "objects"} · take {scene.latestTake ?? "—"}
        </p>
        <StageBar stage={scene.stage} />
        <p className="text-xs font-mono text-muted-foreground" data-testid="handoff-formats">
          Handed off · {scene.handoffFormats.length ? scene.handoffFormats.join(" · ") : "—"}
        </p>
      </article>
    </Link>
  );
}
