/** Who received what from a project (#1097): its receipts, newest first, with their links and checks. */
import { useInfiniteQuery } from "@tanstack/react-query";
import { Link, useRoute } from "wouter";
import { Button } from "@/components/ui/button";
import { apiRequest } from "@/lib/queryClient";
import { packageDate } from "@/components/export/export-history";
import { PACKS } from "@/components/export/types";

interface Delivery {
  packageId: string; sequence: number; digest: string; recipient: string; purpose: string; issuedAt: string; revokedAt: string | null;
  kind: string; scene: { id: string; title: string };
  links: { recipient: string; state: "active" | "expired" | "revoked"; downloads: number; lastDownloadAt: string | null }[];
  claims: { source: "owner" | "recipient"; aspect: string; result: string; recordedAt: string }[];
}
interface Listing { complete: boolean; next: string | null; receipts: Delivery[] }
const LINK = { active: "open", expired: "ended", revoked: "revoked" } as const;

export function Deliveries({ projectId }: { projectId: string }) {
  const endpoint = `/api/projects/${projectId}/receipts`;
  const list = useInfiniteQuery({
    queryKey: [endpoint], initialPageParam: "", staleTime: 0,
    queryFn: async ({ pageParam }) => (await (await apiRequest("GET", endpoint + (pageParam ? `?before=${encodeURIComponent(pageParam)}` : ""))).json()) as Listing,
    getNextPageParam: (last) => last.next ?? undefined,
  });
  const receipts = list.data?.pages.flatMap((p) => p.receipts) ?? [], incomplete = list.data?.pages.some((p) => !p.complete);
  return (
    <section aria-labelledby="deliveries-title" className="min-h-0 flex-1 overflow-y-auto" data-testid="project-deliveries">
      <div className="mx-auto w-full max-w-4xl space-y-6 p-4 sm:p-8">
        <Link href={`/projects/${projectId}`} className="inline-flex min-h-11 items-center text-sm underline underline-offset-4">Back to project</Link>
        <h1 id="deliveries-title" className="font-serif text-3xl">Who received what</h1>
        <p className="max-w-prose text-sm text-muted-foreground">Every receipt issued for a package of this project. Issue one from Export in the scene.</p>
        {list.isPending && <p role="status">Loading receipts…</p>}
        {list.isError && <div role="alert" className="space-y-2 text-sm"><p>The receipts could not be loaded.</p><Button variant="outline" className="min-h-11 sm:min-h-9" onClick={() => void list.refetch()}>Try again</Button></div>}
        {incomplete && <p role="status" className="text-sm">Some earlier receipts are still being added to this list. Open it again to see them.</p>}
        {list.isSuccess && !receipts.length && !incomplete && <p className="text-sm text-muted-foreground">No receipt has been issued in this project.</p>}
        <ul className="divide-y text-sm">
          {receipts.map((r) => (
            <li key={`${r.packageId}/${r.sequence}`} className="space-y-1 py-3">
              <p className="break-words font-medium">{r.recipient}{r.revokedAt && <span className="text-destructive"> · Revoked {packageDate(r.revokedAt)}</span>}</p>
              <p className="break-words">{r.purpose}</p>
              <p className="break-words text-muted-foreground">
                {PACKS.find((p) => p.kind === r.kind)?.title ?? r.kind} of <Link href={`/studio/${r.scene.id}`} className="underline underline-offset-4">{r.scene.title}</Link> · receipt {r.sequence}, {packageDate(r.issuedAt)}
              </p>
              {r.links.map((l, i) => <p key={i} className="text-muted-foreground">Link for {l.recipient}, {LINK[l.state]} · {l.downloads ? `${l.downloads} ${l.downloads === 1 ? "download" : "downloads"}, last ${packageDate(l.lastDownloadAt!)}` : "not downloaded"}</p>)}
              {r.claims.map((c, i) => <p key={i} className="text-muted-foreground">Check typed in by {c.source === "recipient" ? "the recipient" : "you"}: {c.aspect} {c.result}, {packageDate(c.recordedAt)}</p>)}
              <p className="break-all font-mono text-xs text-muted-foreground">sha256 {r.digest}</p>
            </li>
          ))}
        </ul>
        {list.hasNextPage && <Button variant="outline" className="min-h-11 sm:min-h-9" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>Show older receipts</Button>}
      </div>
    </section>
  );
}

export default function ProjectDeliveries() {
  const [, params] = useRoute("/projects/:id/deliveries");
  return params?.id ? <Deliveries key={params.id} projectId={params.id} /> : null;
}
