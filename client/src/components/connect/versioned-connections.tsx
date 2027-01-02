import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Connection } from "@shared/connect-contract";
import { Button } from "@/components/ui/button";
import { apiRequest } from "@/lib/queryClient";
import { serverReason } from "@/lib/request-reason";

type VersionedConnection = Connection & { host: string; hasToken: boolean };

/** Speckle connections (#1124), as GET /api/connections returns them. A token is never shown, only whether there is one. */
export function VersionedConnections({ project }: { project?: { id: string } }) {
  const client = useQueryClient();
  const list = useQuery<{ connections: VersionedConnection[] }>({ queryKey: ["/api/connections"], staleTime: 0, retry: false });
  const revoke = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/connections/${id}`),
    onSuccess: () => void client.invalidateQueries({ queryKey: ["/api/connections"] }),
  });
  const shown = (list.data?.connections ?? []).filter((c) => !c.revokedAt && (!project || c.scope.projectId === project.id));
  return (
    <div className="space-y-2" data-testid="versioned-connections">
      <h3 className="text-sm font-medium">Speckle connections</h3>
      {list.isLoading && <p className="text-sm">Loading connections…</p>}
      {list.error && <p role="alert" className="text-sm text-destructive">{serverReason((list.error as Error).message)}</p>}
      {list.isSuccess && shown.length === 0 && <p className="text-sm text-muted-foreground">No Speckle connections.</p>}
      {shown.length > 0 && (
        <ul className="divide-y rounded-md border">
          {shown.map((c) => {
            const last = c.lastSuccessfulExchange;
            const expired = !!c.expiresAt && Date.parse(c.expiresAt) <= Date.now();
            return (
              <li key={c.connectionId} className="flex flex-wrap items-center justify-between gap-2 p-3" data-testid={`versioned-${c.connectionId}`}>
                <div className="min-w-0 break-words space-y-0.5">
                  <p className="font-medium">{c.label}</p>
                  <p className="text-xs text-muted-foreground">
                    {c.host} · Into Scenographist (read only) ·{" "}
                    {c.scope.sceneId ? "One scene" : c.scope.projectId ? "One project" : "All my scenes"} ·{" "}
                    {c.hasToken ? "private access" : "public models only"} ·{" "}
                    {last ? `last import ${new Date(last.at).toLocaleString()}` : "nothing imported yet"}
                  </p>
                  {expired && <p className="text-xs">Expired: connect again to import</p>}
                </div>
                <Button variant="outline" size="sm" disabled={revoke.isPending} aria-label={`Revoke ${c.label}`} onClick={() => revoke.mutate(c.connectionId)}>
                  Revoke
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {revoke.isError && <p role="alert" className="text-sm text-destructive">Could not revoke: {serverReason((revoke.error as Error).message)}</p>}
    </div>
  );
}
