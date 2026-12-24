/** Recently deleted (#353): what can still be restored, and until when. */
import { useRef, useState } from "react";
import { Link } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { DELETED_KEY, refreshLists } from "@/components/lists/item-dialogs";
import { apiRequest } from "@/lib/queryClient";
import { serverReason } from "@/lib/request-reason";
import type { DeletedItem } from "@shared/schema";

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: "long" });
const what = (item: DeletedItem) =>
  item.kind === "scene" ? `Scene in ${item.projectTitle}` : `Project${item.sceneCount ? ` with ${item.sceneCount} ${item.sceneCount === 1 ? "scene" : "scenes"}` : ", no scenes"}`;

export default function RecentlyDeleted() {
  const client = useQueryClient();
  const list = useQuery<{ days: number; items: DeletedItem[] }>({ queryKey: DELETED_KEY, staleTime: 0 });
  const heading = useRef<HTMLHeadingElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ id: string; reason: string } | null>(null);
  const [restored, setRestored] = useState<DeletedItem | null>(null);
  const restore = async (item: DeletedItem) => {
    if (busy) return;
    setBusy(item.id);
    setFailed(null);
    setRestored(null);
    try {
      await apiRequest("POST", `/api/deleted/${item.kind}s/${encodeURIComponent(item.id)}/restore`, {});
      setRestored(item);
      await refreshLists(client);
      heading.current?.focus();
    } catch (error) {
      setFailed({ id: item.id, reason: serverReason((error as Error).message) });
      void list.refetch();
    } finally {
      setBusy(null);
    }
  };
  const items = list.data?.items ?? [];
  return (
    <div className="flex-1 overflow-auto">
      <div className="mx-auto max-w-4xl space-y-6 p-4 sm:p-6">
        <div>
          <h1 ref={heading} tabIndex={-1} className="font-serif text-2xl focus:outline-none">Recently deleted</h1>
          <p className="text-muted-foreground">Projects and scenes stay here for {list.data?.days ?? 30} days, then they are deleted for good.</p>
        </div>
        {restored && (
          <p role="status" className="rounded-md border p-3 text-sm [overflow-wrap:anywhere]">
            “{restored.title}” is restored. Review links and connected apps it had work again, unless they expired meanwhile.{" "}
            <Link href={restored.kind === "scene" ? `/studio/${restored.id}` : `/projects/${restored.id}`} className="underline underline-offset-4">Open {restored.kind}</Link>
          </p>
        )}
        {failed && !items.some((i) => i.id === failed.id) && <p role="alert" className="text-sm text-destructive">Not restored. {failed.reason}</p>}
        {list.isPending ? (
          <p role="status">Reading deleted items…</p>
        ) : list.isError ? (
          <section role="alert" className="space-y-3">
            <p>Recently deleted could not be read: {serverReason((list.error as Error).message)}</p>
            <Button variant="outline" className="h-11 sm:h-9" disabled={list.isFetching} onClick={() => void list.refetch()}>Retry</Button>
          </section>
        ) : items.length === 0 ? (
          <p className="rounded-md border p-6 text-muted-foreground">Nothing has been deleted in the last {list.data.days} days.</p>
        ) : (
          <ul className="divide-y rounded-md border" aria-label="Deleted projects and scenes">
            {items.map((item) => (
              <li key={`${item.kind}:${item.id}`} className="flex flex-wrap items-center justify-between gap-3 p-4">
                <div className="min-w-0 flex-1 basis-56 space-y-1">
                  <h2 className="font-serif text-lg leading-tight [overflow-wrap:anywhere]">{item.title}</h2>
                  <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{what(item)} · deleted {day(item.deletedAt)}</p>
                  <p className="text-xs">Deleted for good on <time dateTime={item.expiresAt}>{day(item.expiresAt)}</time></p>
                  {item.projectDeleted && <p className="text-xs">Its project is deleted too. Restore the project first.</p>}
                  {failed?.id === item.id && <p role="alert" className="text-xs text-destructive">Not restored. {failed.reason}</p>}
                </div>
                {!item.projectDeleted && (
                  <Button variant="outline" className="h-11 sm:h-9" aria-label={`Restore ${item.title}`} aria-disabled={busy !== null || undefined} onClick={() => void restore(item)}>
                    {busy === item.id ? "Restoring…" : "Restore"}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
