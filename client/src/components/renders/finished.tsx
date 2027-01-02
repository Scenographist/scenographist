import { useRef, useState } from "react";
import { Box } from "lucide-react";
import { Button } from "@/components/ui/button";
import { askedAt, chargeWords, kindWords, renderName, type ListedJob } from "./job-words";
import { RenderLinks } from "./render-links";
import { ShowMore } from "./show-more";

const SHOWN = 6;
const FILTERS = [
  { label: "All", kind: null },
  { label: "Pictures", kind: "Picture" },
  { label: "3D objects", kind: "3D object" },
] as const;

function Preview({ kind, url, at }: { kind: string; url: string | null | undefined; at: string }) {
  const [gone, setGone] = useState(false);
  if (kind === "Picture" && url && !gone)
    return <img src={url} alt={`Picture asked for ${at}`} loading="lazy" onError={() => setGone(true)} className="h-40 w-full bg-muted object-cover" />;
  return (
    <div className="flex h-40 flex-col items-center justify-center gap-2 border-b text-xs text-muted-foreground">
      <Box className="h-8 w-8" aria-hidden />
      <span>{gone ? "This picture could not be loaded" : kind}</span>
    </div>
  );
}

/** The results among the newest 50 jobs, which is all the list route returns. */
export function Finished({ jobs, nameOf, comparable, onOpen }: { jobs: ListedJob[]; nameOf: (id: string) => string | null | undefined; comparable: (id: string) => boolean | undefined; onOpen: (id: string) => void }) {
  const [kind, setKind] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  const rows = jobs.filter((job) => job.status === "succeeded" && (!kind || kindWords(job) === kind));
  const shown = all ? rows : rows.slice(0, SHOWN);
  return (
    <section aria-labelledby="renders-finished" className="space-y-3.5">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex-[1_1_12rem] space-y-1">
          <h2 id="renders-finished" className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Finished</h2>
          <p className="text-xs text-muted-foreground">From your newest 50 jobs</p>
        </div>
        <div role="group" aria-label="Show" className="flex flex-wrap gap-2">
          {FILTERS.map((f) => (
            <Button key={f.label} variant="outline" aria-pressed={kind === f.kind} className={`min-h-11 rounded-full px-4 ${kind === f.kind ? "border-primary bg-primary/10 dark:text-primary" : ""}`} onClick={() => setKind(f.kind)}>
              {f.label}
            </Button>
          ))}
        </div>
      </div>
      {!rows.length && (
        <p className="text-sm text-muted-foreground">{kind ? `No finished ${kind === "Picture" ? "pictures" : "3D objects"} among your newest 50 jobs.` : "Nothing has finished among your newest 50 jobs."}</p>
      )}
      <ul ref={list} className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {shown.map((job) => {
          const what = kindWords(job), name = renderName(what, nameOf(job.id)), at = askedAt(job.createdAt);
          return (
            <li key={job.id} data-testid="finished-card" className="flex min-w-0 flex-col overflow-hidden rounded-lg border bg-card">
              <Preview kind={what} url={job.url} at={at} />
              <div className="space-y-1.5 px-4 pb-1.5 pt-3.5 text-xs text-muted-foreground">
                <h3 className="break-words text-sm font-medium text-foreground">{name}</h3>
                {job.sceneId && <p className="break-words">{job.sceneTitle ?? "Deleted scene"}</p>}
                <p>{chargeWords(job.charge)}</p>
                <p>Asked {at}</p>
                <RenderLinks name={name} sceneId={job.sceneTitle ? job.sceneId : null} compare={comparable(job.id) ? job.id : undefined} onDetails={() => onOpen(job.id)} />
              </div>
            </li>
          );
        })}
      </ul>
      <ShowMore count={rows.length - shown.length} list={list} onShow={() => setAll(true)} />
    </section>
  );
}
