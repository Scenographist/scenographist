/**
 * What a separate checker reported about a package (#1099). A check typed in by
 * a person belongs to a receipt and is never shown as one of these.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { apiRequest } from "@/lib/queryClient";
import { errorStatus, serverReason } from "@/lib/request-reason";
import { packageDate } from "./export-history";
import type { RecordedState } from "./receipt-data";
import type { ValidationSummary } from "./types";

type Value = string | number | boolean | null;
interface Validation {
  available: boolean;
  request: { requestedAt: string; expiresAt: string } | null;
  summary: ValidationSummary;
  lapsed: number;
  results: {
    source: "tool"; id: string; path: string; tool: string; toolVersion: string; result: "passed" | "failed"; ranAt: string;
    checks: { name: string; expected: Value; observed: Value }[];
  }[];
}

/** The delivery line. Null while no tool result holds, so the caller says what it says without one. */
export function validatedState(v: ValidationSummary | null | undefined): RecordedState | null {
  if (!v || v.state === "not-yet") return null;
  const tools = v.tools.join(", ");
  if (v.state === "validated") return { mark: "✓", state: "recorded", text: `Independently validated · all ${v.required} required files passed in ${tools}` };
  if (v.state === "failed") return { mark: "✕", state: "failed", text: `A separate checker found errors · ${tools}` };
  return { mark: "○", state: "not-yet", text: `Not independently validated · ${v.passed} of ${v.required} required files passed in ${tools}` };
}

export function PackageValidation({ packageId }: { packageId: string }) {
  const client = useQueryClient();
  const q = useQuery<Validation | null>({
    queryKey: ["/api/exports", packageId, "validation"],
    staleTime: 0,
    queryFn: async () => {
      try {
        const body = (await (await apiRequest("GET", `/api/exports/${packageId}/validation`)).json()) as Partial<Validation> | null;
        return Array.isArray(body?.results) ? (body as Validation) : null;
      } catch (error) {
        // An older Worker has no such route.
        if (errorStatus(error) === 404) return null;
        throw error;
      }
    },
  });
  const refresh = () => client.invalidateQueries({ queryKey: ["/api/exports", packageId] });
  const ask = useMutation({ mutationFn: () => apiRequest("POST", `/api/exports/${packageId}/validation`), onSuccess: refresh });
  if (q.isError) return <p className="text-xs text-muted-foreground">Could not read the separate check: {serverReason((q.error as Error).message)}</p>;
  const v = q.data;
  if (!v || (!v.available && !v.results.length && !v.lapsed)) return null;
  return (
    <section aria-label="Separate check" className="space-y-2 rounded-sm border p-3 text-xs" data-testid="package-validation">
      <h3 className="font-mono text-muted-foreground">Separate check</h3>
      <p className="text-muted-foreground">A separate tool reads the files and reports what it finds. These are tool results, not statements by a person.</p>
      {v.results.length > 0 && (
        <ul className="space-y-2">
          {v.results.map((r) => (
            <li key={r.id} data-state={r.result}>
              <span aria-hidden>{r.result === "passed" ? "✓ " : "✕ "}</span>
              <span className="break-all font-mono">{r.path}</span> {r.result} · {r.tool} {r.toolVersion}, {packageDate(r.ranAt)}
              <table className="mt-1 w-full">
                <thead className="text-left text-muted-foreground"><tr><th className="font-normal">Check</th><th className="font-normal">Expected</th><th className="font-normal">Found</th></tr></thead>
                <tbody>
                  {r.checks.map((c) => (
                    <tr key={c.name} className={c.expected === c.observed ? "" : "text-destructive"}>
                      <td>{c.name}</td><td className="break-all">{String(c.expected)}</td><td className="break-all">{String(c.observed)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </li>
          ))}
        </ul>
      )}
      {v.lapsed > 0 && <p>{v.lapsed} earlier {v.lapsed === 1 ? "result is" : "results are"} about files that have changed since, so {v.lapsed === 1 ? "it does" : "they do"} not count.</p>}
      {v.request && !v.results.length && <p role="status">Asked for on {packageDate(v.request.requestedAt)}. No result yet.</p>}
      {v.available && (
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" className="min-h-11 sm:min-h-8" disabled={ask.isPending} onClick={() => ask.mutate()}>
            {ask.isPending ? "Asking…" : v.results.length || v.request ? "Ask again" : "Ask for a separate check"}
          </Button>
          {v.request && <Button variant="ghost" size="sm" className="min-h-11 sm:min-h-8" disabled={q.isFetching} onClick={() => void refresh()}>Refresh</Button>}
        </div>
      )}
      {ask.isError && <p role="alert" className="text-destructive">{serverReason((ask.error as Error).message)}</p>}
    </section>
  );
}
