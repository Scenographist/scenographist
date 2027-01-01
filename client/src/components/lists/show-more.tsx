import { useLayoutEffect, useRef, type ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { PartState } from "@/components/project/project-scenes";
import { Button } from "@/components/ui/button";
import { PAGE_SIZE, type PagedList } from "@/hooks/use-paged-list";
import { serverReason } from "@/lib/request-reason";
import type { Page } from "@shared/paging";

/** Under a paged list: how much of it is shown, and the way to more. `matching`: a search or filter is on. */
export function ShowMore({ list, what, matching }: { list: Pick<PagedList, "showMore" | "adding" | "waiting" | "failed"> & { query: { data?: Page<unknown> } }; what: string; matching: boolean }) {
  const { showMore, adding, waiting, failed, query: { data } } = list;
  const line = useRef<HTMLParagraphElement>(null), pressed = useRef(false);
  const more = !!data?.next;
  // The button goes with the last rows: the focus it had stays here, not at the top of the page.
  useLayoutEffect(() => {
    if (!more && pressed.current && document.activeElement === document.body) line.current?.focus({ preventScroll: true });
    pressed.current = false;
  }, [more]);
  if (!data || (!more && data.items.length <= PAGE_SIZE)) return null;
  const rows = matching ? `matching ${what}` : what;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
      {more && (
        <Button variant="outline" className="min-h-11" aria-disabled={adding || undefined} aria-label={failed ? `Retry reading more ${what}` : `Show more ${what}`}
          onClick={() => { pressed.current = true; showMore(); }}>
          {failed ? "Retry" : "Show more"}
        </Button>
      )}
      <p ref={line} tabIndex={-1} aria-live="polite" className="text-xs text-muted-foreground focus:outline-none" data-testid={`${what}-shown`}>
        {more ? `${data.items.length} of ${data.total} ${rows} shown` : `All ${data.items.length} ${rows} are shown`}
        {waiting ? " · more are read when there is a connection" : adding ? " · reading more…" : ""}
      </p>
      {more && failed && <p role="alert" className="basis-full">More {what} could not be read. {serverReason(failed.message)} What is shown stays.</p>}
    </div>
  );
}

/** What a search or filter came to when it has no rows to show, or rows of an earlier one. `settled`: its own answer is here. */
export function MatchState({ query, what, settled, children }: { query: UseQueryResult<Page<unknown>>; what: string; settled: boolean; children: ReactNode }) {
  if (query.isError) return <PartState query={query} what={`matching ${what}`} />;
  if (!settled && query.fetchStatus === "paused") return <PartState query={query} what={`matching ${what}`} again />;
  if (query.data?.items.length) return null;
  return settled ? <>{children}</> : <p role="status" className="text-sm text-muted-foreground">Searching…</p>;
}
