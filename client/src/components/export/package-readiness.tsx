import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import { validatedState } from "./package-validation";
import { PACKS, type PackageReadiness } from "./types";

const STATE_LABEL = {
  ready: "ready",
  expired: "link expired",
  failed: "failed",
  cancelled: "cancelled",
  pending: "not written yet",
} as const;

/** A readiness report with the fields the panel reads; an older Worker may return less. */
export const isReadiness = (r: unknown): r is PackageReadiness =>
  !!r && typeof r === "object" && "source" in r && "counts" in r && Array.isArray((r as PackageReadiness).files);

/** The frozen source of a package, as the panel and the download status name it. */
export function sourceLabel(r: PackageReadiness) {
  const take = r.source.take;
  return take
    ? take.available
      ? `Take ${take.number} “${take.name}”, scene revision ${take.revision}`
      : `Deleted take, frozen at scene revision ${take.revision}`
    : `${r.source.sceneTitle}, scene revision ${r.source.revision}`;
}

/**
 * Package readiness (#140): what a receiver gets from one finished package.
 * Read only; every count is the package manifest's. Shown once the package
 * has stopped writing.
 */
export function PackageReadinessPanel({ packageId }: { packageId: string }) {
  const q = useQuery<PackageReadiness>({
    queryKey: ["/api/exports", packageId, "readiness"],
  });
  if (q.isPending)
    return <p className="text-xs text-muted-foreground">Checking readiness…</p>;
  // A failed refresh keeps the last report on screen, so the package stays identified.
  const stale = q.isError && isReadiness(q.data);
  // A response without the readiness fields (an older Worker) is a failed read, not a crash.
  if (!stale && (q.isError || !isReadiness(q.data)))
    return (
      // Not an alert: the files above stay downloadable whatever this read does.
      <div
        className="text-xs text-muted-foreground"
        data-testid="readiness-error"
      >
        Could not check readiness:{" "}
        {q.isError
          ? (q.error as Error).message
          : "the server did not return a readiness report"}{" "}
        <Button
          variant="ghost"
          size="sm"
          className="h-auto min-h-11 px-1 py-0 sm:min-h-0"
          onClick={() => q.refetch()}
        >
          Retry
        </Button>
      </div>
    );
  const r = q.data as PackageReadiness;
  const pack =
    PACKS.find((p) => p.kind === r.destination.pack)?.title ??
    r.destination.pack;
  const options = Object.entries(r.destination.options);
  return (
    <section
      aria-label="Package readiness"
      className="space-y-2 rounded-md border border-border p-3 text-xs"
      data-testid="readiness"
    >
      <p
        className={r.ready ? "font-medium" : "font-medium text-destructive"}
        role="status"
      >
        {r.ready ? "Ready to hand off" : "Not ready to hand off"}
      </p>
      {stale && (
        <p className="text-muted-foreground" data-testid="readiness-stale">
          Could not refresh readiness: {(q.error as Error).message}. Showing the last report.{" "}
          <Button variant="ghost" size="sm" className="h-auto min-h-11 px-1 py-0 sm:min-h-0" onClick={() => q.refetch()}>
            Retry
          </Button>
        </p>
      )}
      {r.blockers.length > 0 && (
        <ul
          className="list-disc pl-4 text-destructive"
          data-testid="readiness-blockers"
        >
          {r.blockers.map((b) => (
            <li key={b}>{b}</li>
          ))}
        </ul>
      )}
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
        <dt className="text-muted-foreground">Source</dt>
        <dd data-testid="readiness-source">{sourceLabel(r)}</dd>
        <dt className="text-muted-foreground">Destination</dt>
        <dd>
          {pack}
          {r.destination.target ? ` · ${r.destination.target}` : ""}
          {options.length
            ? ` · ${options.map(([k, v]) => `${k}: ${String(v)}`).join(", ")}`
            : ""}
        </dd>
        <dt className="text-muted-foreground">Units</dt>
        <dd>
          Scene {r.units.scene}; drawings in{" "}
          {r.units.display === "imperial" ? "feet and inches" : "metres"}; per
          file below
        </dd>
        <dt className="text-muted-foreground">Files</dt>
        <dd data-testid="readiness-counts">
          {r.counts.files} files · {r.counts.exact} exact ·{" "}
          {r.counts.visualOnly} visual only
          {r.counts.failed ? ` · ${r.counts.failed} failed` : ""}
          {r.counts.expired ? ` · ${r.counts.expired} link expired` : ""}
          {r.counts.cancelled ? ` · ${r.counts.cancelled} cancelled` : ""}
          {r.counts.pending ? ` · ${r.counts.pending} not written` : ""}
        </dd>
        {r.validation && (
          <>
            <dt className="text-muted-foreground">Separate check</dt>
            <dd data-testid="readiness-validation">{validatedState(r.validation)?.text ?? "Not independently validated. This report is the app's own."}</dd>
          </>
        )}
        <dt className="text-muted-foreground">Objects</dt>
        <dd>
          {r.objects.drawn} drawn · {r.objects.exact} exact ·{" "}
          {r.objects.proxies.length} visual proxies
        </dd>
      </dl>
      {r.objects.proxies.length > 0 && (
        <ul className="space-y-0.5" data-testid="readiness-proxies">
          {r.objects.proxies.map((p) => (
            <li key={p.id} className="flex items-center gap-1">
              <ProvenanceTag value="visual only" variant="sheet" /> {p.name} —{" "}
              {p.reason}
            </li>
          ))}
        </ul>
      )}
      {r.assumptions.length > 0 && (
        <div>
          <p className="text-muted-foreground">Assumptions</p>
          <ul className="list-disc pl-4" data-testid="readiness-assumptions">
            {r.assumptions.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ul>
        </div>
      )}
      <table className="w-full font-mono">
        <thead className="text-left text-muted-foreground">
          <tr>
            <th className="font-normal">File</th>
            <th className="font-normal">Units</th>
            <th className="font-normal">State</th>
            <th className="font-normal">Fidelity</th>
          </tr>
        </thead>
        <tbody>
          {r.files.map((f) => (
            <tr key={f.path} data-state={f.state}>
              <td>{f.path}</td>
              <td>{f.units}</td>
              <td
                className={f.state === "ready" ? "" : "text-destructive"}
                title={f.detail ?? undefined}
              >
                {STATE_LABEL[f.state]}
              </td>
              <td>
                <ProvenanceTag
                  value={f.fidelity === "exact" ? "exact" : "visual only"}
                  variant="sheet"
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {r.files.some((f) => f.detail) && (
        <ul
          className="space-y-0.5 text-destructive"
          data-testid="readiness-details"
        >
          {r.files
            .filter((f) => f.detail)
            .map((f) => (
              <li key={f.path}>
                <span className="font-mono">{f.path}</span>: {f.detail}
              </li>
            ))}
        </ul>
      )}
    </section>
  );
}
