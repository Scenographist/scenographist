import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Coins } from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import { serverReason } from "@/lib/request-reason";
import type { Waiting } from "@shared/schema";
import { changedPrices, runOutcome, type NotStarted, type ShownPrice } from "@/lib/run-outcome";
import { Button } from "@/components/ui/button";

export interface McpProposal {
  id: string;
  sceneId: string;
  clientKind: string;
  credits: number;
  rows: { index: number; tool: string; objectName: string; summary: string; credits: number; free: boolean; provider?: string }[];
  createdAt: string;
  /** Set when it can no longer be approved. */
  expiredReason?: string | null;
}

/**
 * Paid MCP calls waiting for the user (#21). A tool whose token may not spend
 * credits gets the cost and its proposal waits here; approving applies it
 * through the command rail's apply service and spends the credits shown. What
 * did not start comes back as a new proposal, with an approval of its own. One
 * that expired says why and can only be dismissed (#1094).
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
  const [outcome, setOutcome] = useState<string | null>(null);
  // Prices that changed since a proposal was made: shown, and what the next approval confirms.
  const [current, setCurrent] = useState<Record<string, ShownPrice[]>>({});
  const decide = useMutation({
    mutationFn: async ({ proposal, action }: { proposal: McpProposal; action: "approve" | "reject" }) =>
      (await apiRequest("POST", `/api/live-links/proposals/${proposal.id}/${action}`,
        action === "approve" ? { prices: paid(proposal).map(({ credits, provider }) => ({ credits, provider: provider ?? "unknown" })) } : {})).json() as Promise<{
        rows?: { objectName: string }[];
        notStarted?: NotStarted[];
        restProposalId?: string | null;
      }>,
    onMutate: () => setOutcome(null),
    onSuccess: ({ rows, notStarted, restProposalId }) => {
      if (rows && notStarted?.length)
        setOutcome(`${runOutcome({ started: rows.map((r) => r.objectName), notStarted })}${restProposalId ? " What did not start waits below for a new approval." : ""}`);
    },
    onError: (e: Error, { proposal }) => {
      const prices = changedPrices(e);
      if (prices) setCurrent((all) => ({ ...all, [proposal.id]: prices }));
      setOutcome(serverReason(e.message));
    },
    onSettled: refresh,
  });
  const paid = (p: McpProposal) => p.rows.filter((r) => !r.free).map((r, i) => ({ ...r, ...current[p.id]?.[i] }));
  const proposals = data?.proposals ?? [];
  const notice = outcome && <p className="text-sm text-destructive" role="alert">{outcome}</p>;
  if (!proposals.length) return notice;
  return (
    <div className={`space-y-2 ${className}`} data-testid="mcp-proposals">
      <p className="text-sm font-medium flex items-center gap-2">
        <Coins className="h-4 w-4 text-muted-foreground" /> Waiting for your approval
      </p>
      {notice}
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
                  {!r.free && r.provider && ` · ${r.provider}`}
                </li>
              ))}
            </ul>
            {p.expiredReason && <p className="text-xs">{p.expiredReason}</p>}
            {current[p.id] && (
              <p className="text-xs">Price now: {current[p.id].map((c) => `${c.credits} credits with ${c.provider}`).join(", ")}</p>
            )}
            <div className="flex items-center gap-2">
              {!p.expiredReason && <Button
                size="sm"
                onClick={() => decide.mutate({ proposal: p, action: "approve" })}
                disabled={decide.isPending}
                data-testid={`button-approve-${p.id}`}
              >
                Approve · {paid(p).reduce((sum, r) => sum + r.credits, 0)} credits
              </Button>}
              <Button
                size="sm"
                variant="outline"
                onClick={() => decide.mutate({ proposal: p, action: "reject" })}
                disabled={decide.isPending}
                data-testid={`button-reject-${p.id}`}
              >
                {p.expiredReason ? "Dismiss" : "Reject"}
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
