import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearch } from "wouter";
import { Button } from "@/components/ui/button";
import { StatusLabel } from "@/components/ui/status-label";
import { apiRequest } from "@/lib/queryClient";
import { relativeTime } from "@/lib/relative-time";
import { serverReason } from "@/lib/request-reason";
import type { Notice, NoticeList } from "@shared/schema";

export const NOTICES_KEY = ["/api/notifications"];
/**
 * The account's notices (#1093). They are kept on the server, so coming back to
 * this tab or back online reads whatever arrived while it was away. When the
 * account came with nothing unread, showing the page does not ask for the list.
 */
export const useNotices = (asked: boolean) =>
  useQuery<NoticeList>({ queryKey: NOTICES_KEY, staleTime: 0, refetchOnWindowFocus: true, refetchOnReconnect: true,
    refetchOnMount: ({ state: { data } }) => asked || !data || data.cursor >= 0 || data.unread > 0 });
/** The unread count. It comes with the account, so opening a page does not ask for the list. */
export const useUnread = (enabled = true) =>
  useQuery<NoticeList>({ queryKey: NOTICES_KEY, enabled, staleTime: Infinity, refetchOnWindowFocus: "always", refetchOnReconnect: "always" }).data?.unread ?? 0;

/** The notices on the dashboard. More opens it with ?notices=1, which moves focus here. */
export function Notices() {
  const client = useQueryClient();
  const asked = new URLSearchParams(useSearch()).get("notices") === "1";
  const list = useNotices(asked), { refetch } = list;
  const heading = useRef<HTMLHeadingElement>(null);
  const loaded = list.isSuccess && list.data.cursor >= 0;
  // Opened from More while the page was there already.
  useEffect(() => { if (asked && !loaded) void refetch({ cancelRefetch: false }); }, [asked]);
  useEffect(() => { if (asked && loaded) heading.current?.focus(); }, [asked, loaded]);
  const refresh = () => Promise.all([NOTICES_KEY, ["/api/dashboard/needs-you"]].map((queryKey) => client.invalidateQueries({ queryKey })));
  // A notice that could not be marked stays unread and says so by staying.
  const read = (notice: Notice) => { if (!notice.read) void apiRequest("POST", `/api/notifications/${notice.id}/read`, {}).catch(() => {}).then(refresh); };
  const readAll = () => { if (loaded) void apiRequest("POST", "/api/notifications/read", { through: list.data.cursor }).catch(() => {}).then(refresh); };
  const rows = list.data?.notifications ?? [];
  if (!asked && !rows.some((n) => !n.read)) return null;
  return (
    <section aria-labelledby="notices-title" className="space-y-2" data-testid="notices">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="notices-title" ref={heading} tabIndex={-1} className="text-xs uppercase tracking-wider text-muted-foreground outline-none">
          Notices{list.data?.unread ? ` · ${list.data.unread} unread` : ""}
        </h2>
        {loaded && !!list.data.unread && <Button size="sm" variant="outline" className="min-h-11" onClick={readAll}>Mark all read</Button>}
      </div>
      {list.error ? <p role="alert" className="text-sm">Notices did not load. {serverReason(list.error.message)}</p>
        : loaded && !rows.length && <p className="text-sm text-muted-foreground">No notices yet.</p>}
      {rows.length > 0 && (
        <ul className="divide-y rounded-md border" aria-label="Notices">
          {(asked ? rows : rows.filter((n) => !n.read)).map((n) => (
            <li key={n.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm" data-testid="notice">
              <div className="min-w-0 space-y-0.5">
                <p className="break-words"><Link href={n.href} className="underline underline-offset-4" onClick={() => read(n)}>{n.text}</Link></p>
                <p className="font-mono text-xs text-muted-foreground">{n.sceneTitle ? `${n.sceneTitle} · ` : ""}<time dateTime={n.at}>{relativeTime(n.at)}</time></p>
              </div>
              {n.read ? null : (
                <span className="flex items-center gap-2">
                  <StatusLabel>Unread</StatusLabel>
                  <Button size="sm" variant="outline" className="min-h-11" aria-label={`Mark read: ${n.text}`} onClick={() => read(n)}>Mark read</Button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
