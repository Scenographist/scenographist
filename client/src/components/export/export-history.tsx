import { useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { StatusLabel } from "@/components/ui/status-label";
import { apiRequest } from "@/lib/queryClient";
import { serverReason } from "@/lib/request-reason";
import { frozenLabel } from "./export-source";
import { expiryText } from "./package-lifetime";
import { ENGINES, PACKS, type PackKind, type PackageExpiry, type PackageSource, type PackageStatus } from "./types";

/** One row of GET /api/scenes/:id/export-history; see worker/routes/exports.ts. */
export interface PastPackage {
  id: string;
  kind: PackKind;
  options: Record<string, unknown>;
  status: PackageStatus["status"];
  error: string | null;
  createdAt: string;
  updatedAt: string;
  expiry?: PackageExpiry;
  source: PackageSource;
  files: { total: number; written: number; missing: number; missingPaths: string[] };
}
interface HistoryPage {
  packages: PastPackage[];
  next: string | null;
}

export const historyKey = (sceneId: string) => ["export-history", sceneId];

/** Read when the sheet opens and again after a package settles; never by the Studio itself. */
export function useExportHistory(sceneId: string, open: boolean) {
  const query = useInfiniteQuery({
    queryKey: historyKey(sceneId),
    enabled: open,
    staleTime: 0,
    initialPageParam: "",
    queryFn: async ({ pageParam }) => {
      const page = (await (
        await apiRequest("GET", `/api/scenes/${sceneId}/export-history${pageParam ? `?before=${encodeURIComponent(pageParam)}` : ""}`)
      ).json()) as Partial<HistoryPage> | null;
      if (!Array.isArray(page?.packages)) throw new Error("The server did not return this scene's packages.");
      return page as HistoryPage;
    },
    getNextPageParam: (last) => last.next,
  });
  return { query, packages: query.data?.pages.flatMap((p) => p.packages) ?? [] };
}
export type ExportHistory = ReturnType<typeof useExportHistory>;

const packName = (kind: PackKind) => PACKS.find((p) => p.kind === kind)!.short;
export const packageDate = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const engineOf = (p: PastPackage) => ENGINES.find((e) => e.value === p.options.target)?.label;
const whole = (p: PastPackage) => p.status === "succeeded" && p.files.total > 0 && p.files.missing === 0 && !p.expiry?.expired;

/** Destinations already written whole from exactly this source, in the order made. */
export function alreadyExported(packages: PastPackage[], source: { takeId: string | null; revision: number }) {
  const kinds = packages
    .filter((p) => whole(p) && (source.takeId ? p.source.take?.id === source.takeId : !p.source.take && p.source.revision === source.revision))
    .map((p) => (engineOf(p) ? `${packName(p.kind)} (${engineOf(p)})` : packName(p.kind)));
  return Array.from(new Set(kinds.reverse()));
}

function state(p: PastPackage): { mark: string; text: string; bad?: boolean } {
  const files = `${p.files.written} of ${p.files.total} files`;
  if (p.status === "failed") return { mark: "✕", text: `Not produced · failed at ${files}`, bad: true };
  if (p.status === "cancelled") return { mark: "–", text: `Not produced · cancelled at ${files}` };
  if (p.status !== "succeeded") return { mark: "○", text: `Still writing · ${files}` };
  return { mark: "✓", text: `Produced · ${p.files.total} ${p.files.total === 1 ? "file" : "files"}` };
}

function missing({ files }: PastPackage) {
  const more = files.missing - files.missingPaths.length;
  return `${files.missing} ${files.missing === 1 ? "file is" : "files are"} no longer stored: ${files.missingPaths.join(", ")}${more > 0 ? ` and ${more} more` : ""}. The ZIP cannot be downloaded whole.`;
}

const FIRST = 3;

/**
 * The scene's earlier packages (#140). Each row names the destination, the
 * frozen source, the state and the date, and opens that package again. Only
 * "produced" is said here: opening the package shows the other two states.
 */
export function ExportHistoryList({ history, onOpen }: { history: ExportHistory; onOpen: (p: PastPackage) => void }) {
  const [shown, setShown] = useState(FIRST);
  const { query, packages } = history;
  const lastValid = packages.find(whole)?.id;
  const rows = packages.slice(0, shown);
  const older = packages.length > shown || query.hasNextPage;
  return (
    <section aria-label="Earlier packages" className="space-y-2 rounded-sm border p-3 text-xs" data-testid="export-history">
      <h3 className="font-mono text-muted-foreground">Earlier packages</h3>
      {query.isPending && <p role="status">Reading earlier packages…</p>}
      {query.isError && (
        <div className="space-y-2">
          <p role="status" className="text-destructive">
            Earlier packages could not be read: {serverReason((query.error as Error).message)}
          </p>
          <Button variant="outline" size="sm" className="min-h-11 sm:min-h-8" disabled={query.isFetching} onClick={() => void query.refetch()}>
            Retry earlier packages
          </Button>
        </div>
      )}
      {query.isSuccess && packages.length === 0 && <p>No package has been exported from this scene yet.</p>}
      {rows.length > 0 && (
        <ul className="divide-y">
          {rows.map((p) => {
            const s = state(p);
            const engine = engineOf(p);
            return (
              <li key={p.id} className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 py-2" data-testid={`export-past-${p.id}`}>
                <div className="min-w-0 flex-1 space-y-0.5 break-words">
                  <p className="flex flex-wrap items-center gap-2">
                    <span>
                      {packName(p.kind)}
                      {engine ? ` · ${engine}` : ""}
                    </span>
                    {p.id === lastValid && <StatusLabel>Last valid</StatusLabel>}
                  </p>
                  <p className="text-muted-foreground">{frozenLabel(p.source)}</p>
                  <p className={s.bad ? "text-destructive" : ""}>
                    <span aria-hidden>{s.mark} </span>
                    {s.text} · <time dateTime={p.createdAt}>{packageDate(p.createdAt)}</time>
                  </p>
                  {expiryText(p.expiry) && <p className="text-muted-foreground">{expiryText(p.expiry)}</p>}
                  {p.files.missing > 0 && !p.expiry?.expired && (
                    <p className="text-destructive">
                      <span aria-hidden>! </span>
                      {missing(p)}
                    </p>
                  )}
                </div>
                <Button variant="outline" size="sm" className="min-h-11 sm:min-h-8" aria-label={`Open package ${p.id}`} onClick={() => onOpen(p)}>
                  Open
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {older && (
        <Button
          variant="ghost"
          size="sm"
          className="min-h-11 sm:min-h-8"
          disabled={query.isFetchingNextPage}
          onClick={() => {
            const next = shown + 10;
            setShown(next);
            if (query.hasNextPage && packages.length < next) void query.fetchNextPage();
          }}
        >
          {query.isFetchingNextPage ? "Reading…" : "Show older packages"}
        </Button>
      )}
    </section>
  );
}

/** The package view of an earlier package: which one it is, never "the current export". */
export function EarlierPackageNote({ past, liveRevision, onReuse, disabled }: { past: PastPackage; liveRevision: number; onReuse: () => void; disabled: boolean }) {
  const behind = !past.source.take && past.source.revision !== liveRevision;
  return (
    <div className="space-y-2 rounded-sm border p-3 text-xs" data-testid="export-earlier">
      <p>
        Earlier {packName(past.kind)} package, exported {packageDate(past.createdAt)}.
        {behind ? ` The live scene is now at revision ${liveRevision}; later edits are not in this package.` : ""}
      </p>
      <Button variant="outline" size="sm" className="min-h-11 sm:min-h-8" disabled={disabled} onClick={onReuse}>
        Export again with these settings
      </Button>
    </div>
  );
}
