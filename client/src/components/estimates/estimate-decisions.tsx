import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { apiRequest } from "@/lib/queryClient";
import { errorStatus, serverReason } from "@/lib/request-reason";
import { approvalProblem, MAX_DECISIONS, type DecisionInput, type EstimateDecision } from "@shared/estimate-decisions";
import type { ProjectEstimate } from "@shared/project-estimates";

const said = { approved: "Approved for production", returned: "Sent back" };

/** The owner's production decision on one saved version (#572). */
export function EstimateDecisions({ endpoint, estimate }: { endpoint: string; estimate: ProjectEstimate }) {
  const id = useId(), client = useQueryClient();
  const [note, setNote] = useState("");
  const history = useQuery<{ decisions: EstimateDecision[] }>({ queryKey: [endpoint] });
  const decisions = history.data?.decisions ?? [], latest = decisions.at(-1);
  const problem = approvalProblem(estimate, new Date().toISOString().slice(0, 10));
  const record = useMutation({
    mutationFn: (decision: DecisionInput["decision"]) => apiRequest("POST", endpoint, { number: decisions.length + 1, decision, note } satisfies DecisionInput),
    onSuccess: () => setNote(""),
    // Also after a refusal: another tab may have decided first.
    onSettled: () => client.invalidateQueries({ queryKey: [endpoint] }),
  });
  const off = !history.isSuccess || record.isPending || decisions.length >= MAX_DECISIONS;
  return <section aria-labelledby={id} className="space-y-3 rounded-md border p-3 text-sm">
    <h3 id={id} className="font-serif text-lg">Production decision</h3>
    {history.isPending && <p role="status">Loading decisions…</p>}
    {history.isError && <div role="alert" className="flex flex-wrap items-center gap-2"><span>Decisions are unavailable.</span><Button type="button" size="sm" variant="outline" onClick={() => void history.refetch()}>Retry</Button></div>}
    {history.isSuccess && <p role="status">{latest ? `${said[latest.decision]} on ${latest.decidedAt.slice(0, 10)}` : "Waiting for a decision"}</p>}
    {decisions.length > 0 && <details>
      <summary className="cursor-pointer">{decisions.length === 1 ? "1 decision" : `${decisions.length} decisions`}</summary>
      <ol className="mt-2 space-y-2">{decisions.map(item => <li key={item.number} className="break-words">
        {item.number}. {said[item.decision]} · {item.decidedAt.slice(0, 10)} · {item.total ?? "Unpriced"} {item.currency}{item.delta && ` · ${item.delta} against the version before`}{item.note && ` · ${item.note}`}
      </li>)}</ol>
    </details>}
    <label className="block space-y-1 text-xs">Decision note
      <textarea className="block min-h-16 w-full rounded-md border border-input bg-background p-2 text-sm" maxLength={500} value={note} onChange={event => setNote(event.target.value)} />
      <span className="text-muted-foreground">Needed to send a version back. It stays out of the client files.</span></label>
    {problem && <p id={`${id}-why`} className="text-xs text-muted-foreground">Not ready to approve. {problem}</p>}
    <div className="flex flex-wrap gap-2">
      <Button type="button" size="sm" disabled={off || !!problem || latest?.decision === "approved"} aria-describedby={problem ? `${id}-why` : undefined} onClick={() => record.mutate("approved")}>Approve for production</Button>
      <Button type="button" size="sm" variant="outline" disabled={off || !note.trim()} onClick={() => record.mutate("returned")}>Send back</Button>
    </div>
    {record.isError && <p role="alert" className="text-destructive">{errorStatus(record.error) === 409 ? serverReason((record.error as Error).message) : "The decision was not saved. Your note is still here."}</p>}
    <p className="text-xs text-muted-foreground">A planning record. It orders nothing and pays for nothing.</p>
  </section>;
}
