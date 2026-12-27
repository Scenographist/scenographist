import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import type { JobChild, JobTree } from "@shared/schema";
import { askedAt, chargeWords, kindWords, percent, reasonWords, renderName, STATUS_WORDS } from "./job-words";
import { RenderLinks } from "./render-links";
import { ShowMore } from "./show-more";

const SHOWN = 10;

/** What still needs waiting for or a decision. Cancelled and replaced jobs need neither; they stay in the details. */
export function NotFinished({
  tree,
  left,
  retryable,
  cancellable,
  onRetry,
  onCancel,
  onOpen,
}: {
  tree: JobTree;
  /** The person cancelled it, although it is stored as failed. */
  left: (job: JobChild) => boolean;
  retryable: (job: JobChild) => boolean;
  cancellable: (status: string) => boolean;
  onRetry: (job: JobChild) => void;
  onCancel: (id: string, label: string) => void;
  onOpen: (id: string) => void;
}) {
  const [all, setAll] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  const rows = tree.scenes
    .flatMap((scene) => scene.jobs.map((job) => ({ job, scene })))
    .filter(({ job }) => STATUS_WORDS[job.status] && !job.superseded && !left(job))
    // What needs a decision first, then what only needs waiting for; newest first in each.
    .sort((a, b) => Number(cancellable(a.job.status)) - Number(cancellable(b.job.status)) || b.job.createdAt.localeCompare(a.job.createdAt));
  const shown = all ? rows : rows.slice(0, SHOWN);
  return (
    <section aria-labelledby="renders-not-finished" className="space-y-2.5">
      <h2 id="renders-not-finished" className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
        Not finished{!tree.nextCursor && rows.length > 0 && ` · ${rows.length}`}
      </h2>
      {tree.nextCursor && <p className="text-xs text-muted-foreground">From your most recent scenes. Older ones are under All job details.</p>}
      {!rows.length && (
        <p className="text-sm text-muted-foreground">
          {tree.available ? "Nothing is waiting, running or failed." : "This list is not available. The flat table under All job details has your newest 50 jobs."}
        </p>
      )}
      <ul ref={list} className="space-y-2.5">
        {shown.map(({ job, scene }) => {
          const name = renderName(kindWords(job), job.objectName);
          const why = reasonWords(job);
          const again = job.retryCost === null ? "Try again" : `Try again · estimate ${job.retryCost} credits`;
          const done = job.status === "running" ? percent(job.progress) : null;
          return (
            <li
              key={job.id}
              data-testid="not-finished-row"
              className={cn("flex flex-wrap items-start gap-x-5 gap-y-3 rounded-lg border bg-card px-4 pb-1.5 pt-4", job.status === "failed" && "border-destructive/50")}
            >
              <span className={cn("w-24 shrink-0 text-sm", job.status === "failed" ? "text-destructive" : job.status === "running" ? "dark:text-primary" : "text-muted-foreground")}>
                {STATUS_WORDS[job.status]}
              </span>
              <div className="min-w-0 flex-[999_1_18rem] space-y-1.5 text-xs text-muted-foreground">
                <h3 className="break-words text-sm font-normal text-foreground">{name}</h3>
                <p className="break-words">{scene.title} · asked {askedAt(job.createdAt)}</p>
                {why && <p className="break-words text-foreground">{why}</p>}
                <p>{chargeWords(job.charge)}</p>
                {done !== null && (
                  <div className="space-y-1.5">
                    <p>{done}% done</p>
                    <Progress value={done} className="h-1" aria-label={name} />
                  </div>
                )}
                <RenderLinks name={name} sceneId={scene.sceneId} onDetails={() => onOpen(job.id)} />
              </div>
              <div className="flex flex-wrap gap-2 pb-2.5">
                {retryable(job) && (
                  <Button variant="outline" className="min-h-11 whitespace-normal border-primary dark:text-primary" aria-label={`${again}: ${name}`} onClick={() => onRetry(job)}>
                    {again}
                  </Button>
                )}
                {cancellable(job.status) && (
                  <Button variant="outline" className="min-h-11" aria-label={`Cancel: ${name}`} onClick={() => onCancel(job.id, job.objectName ?? kindWords(job))}>Cancel</Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <ShowMore count={rows.length - shown.length} list={list} onShow={() => setAll(true)} />
    </section>
  );
}
