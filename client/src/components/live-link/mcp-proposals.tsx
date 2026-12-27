import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Coins } from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import { serverReason } from "@/lib/request-reason";
import type { Waiting } from "@shared/schema";
import { Button } from "@/components/ui/button";

export interface McpProposal {
  id: string;
  sceneId: string;
  clientKind: string;
  credits: number;
  rows: { index: number; tool: string; objectName: string; summary: string; credits: number; free: boolean }[];
  createdAt: string;
  /** Set when it can no longer be approved. */
  expiredReason?: string | null;
}

/**
 * Paid MCP calls waiting for the user (#21). A tool whose token may not spend
 * credits gets the cost and its proposal waits here; approving applies it
 * through the command rail's apply service and spends the credits shown. One that
 * expired says why and can only be dismissed (#1094).
 */
export function McpProposalsList({ sceneId, className = "" }: { sceneId?: string; className?: string }) {
  const client = useQueryClient();
  const path = `/api/live-links/proposals${sceneId ? `?sceneId=${encodeURIComponent(sceneId)}` : ""}`;
  // The account answer, read when the page opened, says when there is none to ask for.
  const account = client.getQueryState<{ waiting?: Waiting | null }>(["/api/auth/user"]);
  const { data } = useQuery<{ proposals: McpProposal[] }>({
    queryKey: [path], staleTime: 60_000, refetchOnWindowFocus: "always",
    initialData: account?.data?.waiting?.proposals === 0 ? { proposals: [] } : undefined,
    initialDataUpdatedAt: account?.dataUpdatedAt,
  });
  const refresh = () => {
    void client.invalidateQueries({ queryKey: [path] });
    void client.invalidateQueries({ queryKey: ["/api/live-links"] });
    void client.invalidateQueries({ queryKey: ["/api/dashboard/needs-you"] });
  };
  const decide = useMutation({
    mutationFn: ({ id, action }: { id: string; action: "approve" | "reject" }) =>
      apiRequest("POST", `/api/live-links/proposals/${id}/${action}`, {}),
    // A refusal may mean it expired or was answered elsewhere: read it again.
    onSettled: refresh,
  });
  const proposals = data?.proposals ?? [];
  if (!proposals.length) return null;
  return (
    <div className={`space-y-2 ${className}`} data-testid="mcp-proposals">
      <p className="text-sm font-medium flex items-center gap-2">
        <Coins className="h-4 w-4 text-muted-foreground" /> Waiting for your approval
      </p>
      <ul className="divide-y text-sm">
        {proposals.map((p) => (
          <li key={p.id} className="py-2 space-y-1" data-testid={`row-proposal-${p.id}`}>
            <p className="text-xs text-muted-foreground">
              From {p.clientKind} · {new Date(p.createdAt).toLocaleString()}
            </p>
            <ul className="text-xs">
              {p.rows.map((r) => (
                <li key={r.index}>
                  {r.summary || `${r.tool} ${r.objectName}`}
                </li>
              ))}
            </ul>
            {p.expiredReason && <p className="text-xs">{p.expiredReason}</p>}
            <div className="flex items-center gap-2">
              {!p.expiredReason && <Button
                size="sm"
                onClick={() => decide.mutate({ id: p.id, action: "approve" })}
                disabled={decide.isPending}
                data-testid={`button-approve-${p.id}`}
              >
                Approve · {p.credits} credits
              </Button>}
              <Button
                size="sm"
                variant="outline"
                onClick={() => decide.mutate({ id: p.id, action: "reject" })}
                disabled={decide.isPending}
                data-testid={`button-reject-${p.id}`}
              >
                {p.expiredReason ? "Dismiss" : "Reject"}
              </Button>
            </div>
          </li>
        ))}
      </ul>
      {decide.isError && (
        <p className="text-sm text-destructive" role="alert">
          {serverReason((decide.error as Error).message)}
        </p>
      )}
    </div>
  );
}
