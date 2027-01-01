/** A list the server gives in pages (#1089): what was read so far, and the way to the next rows. */
import { useEffect, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useDebounce } from "@/hooks/use-debounce";
import { apiRequest } from "@/lib/queryClient";
import { PAGE_LIMIT, writeCursor, type Page } from "@shared/paging";

/** Rows a list opens with, and that each "Show more" adds. */
export const PAGE_SIZE = 24;
interface Row { id: string; updatedAt: string }

/** An edited row moves between two pages, so one that is here already is not added again. */
function join<P extends Page<Row>>(list: P, page: P): P {
  const have = new Set(list.items.map((row) => row.id));
  return { ...page, items: [...list.items, ...page.items.filter((row) => !have.has(row.id))] } as P;
}
/** What to ask the server for while a person types: the text once typing stops, nothing at once when it is cleared. */
export function useAsked(text: string) {
  const needle = text.trim(), asked = useDebounce(needle, needle ? 250 : 0);
  return needle && asked;
}
const pagesKey = (path: string, search: string) => [path, "pages", search];

/**
 * `filters` go to the server; an empty one is left out. The key starts with the
 * path, so whatever has the list read again after a change has these rows read
 * again too: as many as are shown, in the largest pages the server gives.
 */
export function usePagedList<T extends Row, P extends Page<T> = Page<T>>(path: string, filters: Record<string, string> = {}) {
  const client = useQueryClient();
  const search = new URLSearchParams(Object.entries(filters).filter(([, value]) => value)).toString();
  const queryKey = pagesKey(path, search);
  const read = async (of: string, limit: number, cursor?: string | null, signal?: AbortSignal) =>
    (await apiRequest("GET", `${path}?limit=${limit}${of && `&${of}`}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, undefined, undefined, signal)).json() as Promise<P>;

  const query = useQuery<P>({
    queryKey,
    staleTime: 0,
    queryFn: async ({ signal }) => {
      // Asked anew each time: "Show more" may add rows while this reads.
      const missing = (have: number) => Math.max(client.getQueryData<P>(queryKey)?.items.length ?? 0, 1) - have;
      const size = (rows: number) => Math.min(Math.max(rows, PAGE_SIZE), PAGE_LIMIT);
      let list = await read(search, size(missing(0)), null, signal);
      while (list.next && missing(list.items.length) > 0) list = join(list, await read(search, size(missing(list.items.length)), list.next, signal));
      // The only row was deleted while the server read it.
      return list.items.length || list.next ? list : { ...list, total: 0 };
    },
    // The rows stay while other filters are asked for. Those of another account do not: its lists are reset.
    placeholderData: (before) => before,
  });

  // The filters whose next page is read now: a second press before the page is drawn again asks for nothing.
  const reading = useRef<string | null>(null);
  const more = useMutation({
    onSettled: (_page, _error, of) => { if (reading.current === of) reading.current = null; },
    mutationFn: async (of: string) => {
      const key = pagesKey(path, of);
      // An answer on its way, or one that failed, comes first: the next page follows what is really there.
      if (query.isFetching || query.isError) {
        const { error } = await query.refetch({ cancelRefetch: false });
        if (error) throw error;
      }
      for (;;) {
        const before = client.getQueryData<P>(key);
        if (!before?.next) return;
        const page = await read(of, PAGE_SIZE, before.next);
        // Only onto the end it was asked for: the list may have been read again meanwhile.
        const now = client.setQueryData<P>(key, (list) => (list?.next === before.next ? join(list, page) : list));
        if (!now) return;
        if (now.next && now.items.length <= before.items.length) continue; // Nothing new in it: those rows moved or were deleted.
        // Something was added, deleted or edited elsewhere: the order or the count is no longer right.
        if (now.total !== before.total || (!now.next && now.items.length !== now.total)) void client.invalidateQueries({ queryKey: key, exact: true });
        return;
      }
    },
  });

  // Opening the page again reads one page, however many were shown when it was left.
  useEffect(() => () => {
    client.setQueriesData<P>({ queryKey: [path, "pages"] }, (list) => {
      const last = list?.items[PAGE_SIZE - 1];
      if (list && last && list.items.length > PAGE_SIZE)
        return { ...list, items: list.items.slice(0, PAGE_SIZE), next: writeCursor({ at: last.updatedAt, id: last.id }) };
    });
  }, [client, path]);

  // What "Show more" came to belongs to the filters it was pressed for.
  const own = more.variables === search;
  return {
    query,
    showMore: () => {
      if (reading.current === search || query.isPlaceholderData) return;
      reading.current = search;
      more.mutate(search);
    },
    adding: own && more.isPending,
    waiting: own && more.isPaused,
    failed: own ? more.error : null,
  };
}
export type PagedList = ReturnType<typeof usePagedList<Row>>;
