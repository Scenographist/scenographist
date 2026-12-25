import { useState } from "react";
import type { BriefReferenceAssertion } from "@shared/brief-reference-evidence";

type Region = { left: number; top: number; right: number; bottom: number };
const percent = (value: number) => `${Math.round(value * 100)}%`;
const inWords = (r: Region) =>
  `${percent(r.left)} to ${percent(r.right)} from the left, ${percent(r.top)} to ${percent(r.bottom)} from the top`;
/** Characters of the brief shown on each side of an excerpt. */
const CONTEXT = 60;

/** The marked area. Dashed outside, solid inside, so it reads on any picture without relying on colour. */
const Mark = ({ region }: { region: Region }) => (
  <span aria-hidden="true" data-testid="source-mark" className="absolute border-2 border-primary outline-dashed outline-2 outline-background"
    style={{ left: `${region.left * 100}%`, top: `${region.top * 100}%`,
      width: `${(region.right - region.left) * 100}%`, height: `${(region.bottom - region.top) * 100}%` }} />
);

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
  if (locator.kind === "pdf")
    return (
      <figure className="space-y-1">
        <div className="relative h-28 w-20 border bg-muted"><Mark region={locator.region} /></div>
        <figcaption>
          Page {locator.page}, {inWords(locator.region)}. The outline shows the position only.{" "}
          <a className="underline" href={`${url}#page=${locator.page}`} target="_blank" rel="noreferrer">Open page {locator.page}</a>
        </figcaption>
      </figure>
    );
  return (
    <figure className="space-y-1">
      {failed === url
        ? <p>The picture could not be opened.</p>
        : <div className="relative w-fit max-w-full overflow-hidden border">
            <img src={url} alt="Reference picture" className="block max-h-48 max-w-full" onError={() => setFailed(url)} />
            <Mark region={locator.region} />
          </div>}
      <figcaption>Marked area: {inWords(locator.region)}.</figcaption>
    </figure>
  );
}
