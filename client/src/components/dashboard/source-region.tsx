import { useState } from "react";
import { DocumentView } from "@/components/references/document-view";
import { Mark, type Region } from "@/components/references/sheet";
import type { BriefReferenceAssertion } from "@shared/brief-reference-evidence";

const percent = (value: number) => `${Math.round(value * 100)}%`;
const inWords = (r: Region) =>
  `${percent(r.left)} to ${percent(r.right)} from the left, ${percent(r.top)} to ${percent(r.bottom)} from the top`;
/** Characters of the brief shown on each side of an excerpt. */
const CONTEXT = 60;

function Excerpt({ brief, start, end }: { brief: string; start: number; end: number }) {
  const from = Math.max(0, start - CONTEXT), to = Math.min(brief.length, end + CONTEXT);
  // Split between whole characters, never inside an emoji or other pair.
  const before = brief.slice(from, start).replace(/^[\uDC00-\uDFFF]/, ""), after = brief.slice(end, to).replace(/[\uD800-\uDBFF]$/, "");
  return (
    <blockquote className="whitespace-pre-wrap break-words border-l-2 pl-2">
      {from > 0 && "…"}{before}<mark className="bg-transparent font-semibold text-foreground underline decoration-2">{brief.slice(start, end)}</mark>{after}{to < brief.length && "…"}
    </blockquote>
  );
}

/** Where a statement comes from: the marked part of its picture, page, text or model (#551). */
export function SourceRegion({ projectId, brief, assertion }: {
  projectId: string;
  /** The saved brief the excerpt offsets belong to. */
  brief: string;
  assertion: BriefReferenceAssertion;
}) {
  const { locator, status } = assertion;
  const [failed, setFailed] = useState<string | null>(null);
  // The offsets still point somewhere after the text changes, but no longer at what was read.
  if (locator.kind === "brief-text")
    return status === "needs-review" || locator.end > brief.length
      ? <p>The brief changed since this was read, so its place is not shown.</p>
      : <Excerpt brief={brief} start={locator.start} end={locator.end} />;
  if (locator.kind === "glb")
    return <p>{locator.node === undefined ? "The whole model" : `Model part ${locator.node}`}, read in metres with Y up.</p>;

  const url = `/api/projects/${encodeURIComponent(projectId)}/files/${locator.fileId}`;
  if (locator.kind === "pdf") {
    const place = `Page ${locator.page}, ${inWords(locator.region)}.`;
    return (
      <figure className="space-y-1">
        <div className="relative h-28 w-20 border bg-muted"><Mark region={locator.region} /></div>
        <figcaption>
          {place} The outline shows the position only.{" "}
          <a className="underline" href={`${url}#page=${locator.page}`} target="_blank" rel="noreferrer">Open page {locator.page}</a>
        </figcaption>
        <DocumentView url={url} region={locator.region} place={`Marked area: ${place.toLowerCase()}`} page={locator.page} />
      </figure>
    );
  }
  const place = `Marked area: ${inWords(locator.region)}.`;
  return (
    <figure className="space-y-1">
      {failed === url
        ? <p>The picture could not be opened.</p>
        : <div className="relative w-fit max-w-full overflow-hidden border">
            <img src={url} alt="Reference picture" className="block max-h-48 max-w-full" onError={() => setFailed(url)} />
            <Mark region={locator.region} />
          </div>}
      <figcaption>{place}</figcaption>
      {failed !== url && <DocumentView url={url} region={locator.region} place={place} />}
    </figure>
  );
}
