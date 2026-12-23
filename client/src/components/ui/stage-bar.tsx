import { sceneStages, stageLabels, type SceneStage } from "@shared/schema";
import { cn } from "@/lib/utils";

/**
 * Five-stage progress bar for scene cards. Mint = current stage, grey = done,
 * outline = ahead. `failed` names the job that failed at the current stage.
 */
export function StageBar({
  stage,
  state = "default",
  failed,
}: {
  stage?: SceneStage;
  state?: "default" | "loading" | "empty" | "disabled";
  failed?: string;
}) {
  if (state === "loading")
    return <p role="status" className="font-mono text-xs text-muted-foreground">Loading stage…</p>;
  if (state === "empty" || !stage)
    return <p className="font-mono text-xs text-muted-foreground">no scenes yet</p>;
  const current = sceneStages.indexOf(stage);
  return (
    <div className={cn("space-y-1", state === "disabled" && "opacity-50")} data-state={failed ? "error" : state}>
      <ol className="grid grid-cols-5 gap-1" aria-label={`Stage: ${stageLabels[stage]}`}>
        {sceneStages.map((s, i) => (
          <li key={s} className="space-y-1" aria-current={s === stage ? "step" : undefined}>
            <span
              className={cn(
                "block h-1.5 rounded-sm",
                i === current ? (failed ? "bg-destructive" : "bg-primary") : i < current ? "bg-muted-foreground/50" : "border bg-transparent",
              )}
              data-current={s === stage}
            />
            <span className={cn("block text-xs font-mono break-words", s === stage ? "text-foreground" : "text-muted-foreground")}>
              {stageLabels[s]}
            </span>
          </li>
        ))}
      </ol>
      {failed && <p role="alert" className="font-mono text-xs text-destructive">{failed}</p>}
    </div>
  );
}
