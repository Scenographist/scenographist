/**
 * What a tool returned about a published take (#1126), compared with the scene
 * as it is now. The comparison and its words are those of Review a return
 * (#561). Nothing changes until the owner accepts.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ExternalReturnFinding } from "@shared/export/external-return";
import type { DisplayUnits } from "@shared/units";
import { Button } from "@/components/ui/button";
import { fieldName, held, show } from "@/components/takes/review-return";
import { apiRequest } from "@/lib/queryClient";
import { errorStatus, serverReason } from "@/lib/request-reason";

type Finding = ExternalReturnFinding & { objectName: string | null; ready: boolean };
interface Change {
  id: string;
  receivedAt: string;
  takeName: string | null;
  returnDigest: string;
  findings: Finding[];
  problem: string | null;
}
interface Pulled {
  revision: number;
  units: DisplayUnits;
  materials: Record<string, string>;
  waiting: number;
  changes: Change[];
}

export function LiveLinkChanges({ connectionId, name, sceneId }: { connectionId: string; name: string; sceneId: string }) {
  const queries = useQueryClient();
  const [done, setDone] = useState("");
  const pulled = useQuery<Pulled>({
    queryKey: ["live-link-pull", connectionId, sceneId],
    queryFn: async () => (await apiRequest("POST", `/api/live-links/${connectionId}/pull`, { sceneId })).json(),
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
  const refresh = () => {
    void pulled.refetch();
    void queries.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith("/api/live-links") });
  };
  if (pulled.isLoading) return <p role="status" className="text-xs">Comparing with the scene…</p>;
  if (pulled.isError && !pulled.data) return <p role="alert" className="text-xs text-destructive">{serverReason((pulled.error as Error).message)}</p>;
  const view = pulled.data!;
  return (
    <section aria-label={`Changes returned by ${name}`} className="border-t pt-2 text-xs space-y-3">
      {done && <p role="status">{done}</p>}
      {view.changes.length === 0 && <p>Nothing is waiting.</p>}
      {view.waiting > view.changes.length && <p>Showing the oldest {view.changes.length} of {view.waiting}.</p>}
      {view.changes.map((change) => (
        // A new comparison starts with nothing chosen.
        <Returned key={`${change.id}-${view.revision}`} change={change} view={view}
          onDone={(message) => { setDone(message); refresh(); }} onStale={(message) => { setDone(message); refresh(); }} />
      ))}
    </section>
  );
}

function Returned({ change, view, onDone, onStale }: {
  change: Change; view: Pulled; onDone: (message: string) => void; onStale: (message: string) => void;
}) {
  const [accepted, setAccepted] = useState<ReadonlySet<Finding>>(new Set());
  const answer = useMutation({
    mutationFn: async (accept: boolean) => {
      const url = `/api/live-links/changes/${change.id}`;
      if (!accept) {
        await apiRequest("POST", `${url}/reject`, {});
        return "Rejected. The scene was not changed.";
      }
      const res = await apiRequest("POST", `${url}/accept`, {
        revision: view.revision, returnDigest: change.returnDigest,
        changes: Array.from(accepted, (f) => ({ id: f.occurrenceId, field: f.field })),
      });
      return `Applied as scene revision ${((await res.json()) as { revision: number }).revision}.`;
    },
    onSuccess: onDone,
    onError: (error) => { if (errorStatus(error) === 409) onStale(serverReason((error as Error).message)); },
  });
  const materials = new Map(Object.entries(view.materials));
  const compared = change.findings.filter((f) => f.field && f.state !== "unchanged");
  const problems = change.findings.filter((f) => !f.field && f.reason !== "omitted_from_return");
  const omitted = change.findings.filter((f) => f.reason === "omitted_from_return").length;
  const toggle = (f: Finding) => setAccepted((all) => {
    const next = new Set(all);
    if (!next.delete(f)) next.add(f);
    return next;
  });
  return (
    <article className="border p-2 space-y-2" data-testid={`returned-${change.id}`}>
      <p className="text-muted-foreground">
        {change.takeName ? `About the published take “${change.takeName}”. ` : ""}Received {new Date(change.receivedAt).toLocaleString()}.
      </p>
      {change.problem && <p role="alert">{change.problem}</p>}
      {compared.map((f) => {
        const label = `${f.objectName ?? f.occurrenceId} · ${fieldName[f.field!]}`;
        return (
          <div key={`${f.occurrenceId}-${f.field}`} role="group" aria-label={label} className="border-t pt-2 space-y-1">
            <p className="font-bold break-words">{label}</p>
            <dl className="grid grid-cols-[5rem_1fr] gap-x-2 gap-y-1 sm:grid-cols-3">
              {([["Sent", f.before], ["Current", f.current], ["Returned", f.returned]] as const).map(([heading, value]) => (
                <div key={heading} className="contents sm:block">
                  <dt className="text-muted-foreground">{heading}</dt>
                  <dd className="break-words">{show(f.field!, value, view.units, materials)}</dd>
                </div>
              ))}
            </dl>
            {f.ready ? (
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={accepted.has(f)} disabled={answer.isPending} onChange={() => toggle(f)} />
                Accept returned value
              </label>
            ) : (
              <p className="text-muted-foreground">
                {f.state === "conflict" ? "Changed in both. The current value is kept. To use the returned value, set it on the object in Studio."
                  : f.state === "keep_local" ? "Changed only here. The current value is kept."
                  : held[f.reason]}
              </p>
            )}
          </div>
        );
      })}
      {problems.map((f, i) => (
        <p key={i} className="border-t pt-2 break-words">
          {f.objectName ?? `Returned item ${(f.row ?? 0) + 1}`}: {held[f.reason]}
        </p>
      ))}
      {omitted > 0 && (
        <p className="text-muted-foreground">
          {omitted} {omitted === 1 ? "object was" : "objects were"} not in the return and {omitted === 1 ? "is" : "are"} kept. Leaving an object out does not delete it.
        </p>
      )}
      {Array.from(accepted).some((f) => f.field === "position_m" || f.field === "rotation_deg") && (
        <p className="text-muted-foreground">If you move a lighting bar, what hangs on it moves too.</p>
      )}
      {answer.isError && <p role="alert" className="text-destructive">{serverReason((answer.error as Error).message)}</p>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={!accepted.size || answer.isPending} onClick={() => answer.mutate(true)}>
          Accept {accepted.size} and finish
        </Button>
        <Button size="sm" variant="outline" disabled={answer.isPending} onClick={() => answer.mutate(false)}>
          Reject this return
        </Button>
      </div>
      {accepted.size > 0 && <p className="text-muted-foreground">Values you do not accept are left out.</p>}
    </article>
  );
}
