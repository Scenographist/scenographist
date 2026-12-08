import { Link } from "wouter";
import { sceneStages, stageLabels, type DashboardScene, type SceneStage } from "@shared/schema";
import { formatLength } from "@/lib/units";
import { StatusLabel } from "@/components/ui/status-label";
import { cn } from "@/lib/utils";

export function StageBar({ stage }: { stage: SceneStage }) {
  return (
    <ol className="grid grid-cols-5 gap-1" aria-label={`Stage: ${stageLabels[stage]}`}>
      {sceneStages.map((s) => (
        <li key={s} className="space-y-1" aria-current={s === stage ? "step" : undefined}>
          <span
            className={cn(
              "block h-1.5 rounded-sm",
              s === stage ? "bg-primary" : sceneStages.indexOf(s) < sceneStages.indexOf(stage) ? "bg-muted-foreground/50" : "bg-muted",
            )}
            data-current={s === stage}
          />
          <span className={cn("block text-xs font-mono break-words", s === stage ? "text-foreground" : "text-muted-foreground")}>
            {stageLabels[s]}
          </span>
        </li>
      ))}
    </ol>
  );
}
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
