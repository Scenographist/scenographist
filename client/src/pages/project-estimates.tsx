import { EstimateLinks } from "@/components/export/package-links";
import { useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useRoute } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EstimateDecisions } from "@/components/estimates/estimate-decisions";
import { EstimateTake } from "@/components/estimates/estimate-take";
import { apiRequest } from "@/lib/queryClient";
import { useShortcut } from "@/lib/shortcuts";
import { clientEstimate, estimateSchema, estimateSummary, type EstimateLine, type EstimateVersion, type ProjectEstimate, leadText } from "@shared/project-estimates";

const now = () => new Date().toISOString().slice(0, 10);
const newLine = (): EstimateLine => ({
  id: crypto.randomUUID(), label: "", clientLabel: null, quantity: "1", unit: "each", quote: null, leadDays: null, internalNote: "",
});
const selectClass = "block min-h-9 w-full rounded-md border border-input bg-background px-2 text-sm";
const fieldClass = "block min-w-0 space-y-1 text-xs";

function EstimateEditor({ projectId, endpoint, base, saved, cancel }: {
  projectId: string; endpoint: string; base?: EstimateVersion; saved: (version: EstimateVersion) => void; cancel: () => void;
}) {
  const [draft, setDraft] = useState<ProjectEstimate>(() => base
    ? { ...structuredClone(base.estimate), previousId: base.id, asOf: now() }
    : { version: 1, label: "", asOf: now(), currency: "", previousId: null, lines: [newLine()], exchangeRates: [] });
  const [invalid, setInvalid] = useState("");
  const parsed = estimateSchema.safeParse(draft);
  const totals = parsed.success ? estimateSummary(parsed.data, base?.estimate) : null;
  const save = useMutation({
    mutationFn: async (value: ProjectEstimate) => (await apiRequest("POST", endpoint, value)).json() as Promise<EstimateVersion>,
    onSuccess: saved,
  });
  const submit = () => {
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      setInvalid(`Check ${issue.path.join(" / ") || "estimate"} · ${issue.message}`);
      return;
    }
    setInvalid("");
    if (!save.isPending) save.mutate(parsed.data);
  };
  useShortcut({ id: "estimate-save-version", group: "Estimates", label: "Save estimate version", key: "", run: submit });
  const patchLine = (id: string, patch: Partial<EstimateLine>) => setDraft(current => ({
    ...current, lines: current.lines.map(line => line.id === id ? { ...line, ...patch } : line),
  }));
  return <form onSubmit={event => { event.preventDefault(); submit(); }} className="space-y-6">
    <div className="grid gap-3 sm:grid-cols-3">
      <label className={fieldClass}>Internal estimate name<Input required maxLength={100} value={draft.label} onChange={event => setDraft({ ...draft, label: event.target.value })} /></label>
      <label className={fieldClass}>As-of date<Input type="date" required value={draft.asOf} onChange={event => setDraft({ ...draft, asOf: event.target.value })} /></label>
      <label className={fieldClass}>Estimate currency<Input required maxLength={3} value={draft.currency} onChange={event => setDraft({ ...draft, currency: event.target.value.toUpperCase() })} /></label>
    </div>
    <EstimateTake projectId={projectId} draft={draft} onChange={setDraft} />
    <section className="space-y-2" aria-labelledby="estimate-lines">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-serif text-xl" id="estimate-lines">Estimate lines</h2>
        <Button type="button" variant="outline" size="sm" disabled={draft.lines.length >= 100} onClick={() => setDraft({ ...draft, lines: [...draft.lines, newLine()] })}>Add line</Button>
      </div>
      {draft.lines.map((line, index) => {
        const row = totals?.rows.find(entry => entry.id === line.id);
        return <details key={line.id} className="rounded-md border p-3" open={draft.lines.length === 1 || undefined}>
          <summary className="cursor-pointer break-words">
            {line.label || `Line ${index + 1}`} · {row?.amount ?? "Unpriced"} {row?.amount ? draft.currency : ""}
            {row && row.status !== "priced" && ` · ${row.status}`}
          </summary>
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <label className={fieldClass}>Line name<Input value={line.label} maxLength={100} onChange={e => patchLine(line.id, { label: e.target.value })} /></label>
            <label className={fieldClass}>Quantity<Input inputMode="decimal" value={line.quantity} onChange={e => patchLine(line.id, { quantity: e.target.value })} /></label>
            <label className={fieldClass}>Unit<select className={selectClass} value={line.unit} onChange={e => patchLine(line.id, { unit: e.target.value as EstimateLine["unit"] })}>
              {["each", "m", "m²", "hour", "day", "lot"].map(unit => <option key={unit}>{unit}</option>)}
            </select></label>
            <label className={fieldClass}>Cost method<select className={selectClass} value={line.method ?? ""} onChange={e => patchLine(line.id, { method: (e.target.value || undefined) as EstimateLine["method"] })}>
              <option value="">Unspecified</option><option value="purchase">Purchase</option><option value="hire">Hire</option><option value="reuse">Reuse</option><option value="labour">Labour</option>
            </select></label>
            <label className={fieldClass}>Waste allowance (%)<Input inputMode="decimal" value={line.wastePercent ?? ""} onChange={e => patchLine(line.id, { wastePercent: e.target.value || undefined })} /><span className="text-muted-foreground">Increases the quantity used to calculate cost.</span></label>
            <label className={fieldClass}>Cost basis<select className={selectClass} value={line.quote?.basis ?? "unknown"} onChange={e => {
              const basis = e.target.value as "unknown" | "supplier-quote" | "allowance";
              patchLine(line.id, { quote: basis === "unknown" ? null : { ...(line.quote ?? { unitCost: "", currency: draft.currency, source: "", validUntil: null }), basis } });
            }}><option value="unknown">Unpriced</option><option value="supplier-quote">Supplier quote</option><option value="allowance">Assumed allowance</option></select></label>
            {line.quote && <>
              <label className={fieldClass}>Supplier unit cost<Input inputMode="decimal" value={line.quote.unitCost} onChange={e => patchLine(line.id, { quote: { ...line.quote!, unitCost: e.target.value } })} /></label>
              <label className={fieldClass}>Supplier currency<Input maxLength={3} value={line.quote.currency} onChange={e => patchLine(line.id, { quote: { ...line.quote!, currency: e.target.value.toUpperCase() } })} /></label>
              <label className={fieldClass}>Internal source reference<Input maxLength={100} value={line.quote.source} onChange={e => patchLine(line.id, { quote: { ...line.quote!, source: e.target.value } })} /></label>
              <label className={fieldClass}>Quote expiry<Input type="date" value={line.quote.validUntil ?? ""} onChange={e => patchLine(line.id, { quote: { ...line.quote!, validUntil: e.target.value || null } })} /></label>
            </>}
            <label className={fieldClass}>Lead time basis<select className={selectClass} value={line.leadDays?.basis ?? "unknown"} onChange={e => {
              const basis = e.target.value as "unknown" | "supplier" | "assumed";
              patchLine(line.id, { leadDays: basis === "unknown" ? null : { ...(line.leadDays ?? { minimum: Number.NaN, maximum: Number.NaN }), basis } });
            }}><option value="unknown">Unknown</option><option value="supplier">Supplier</option><option value="assumed">Assumed</option></select></label>
            {line.leadDays && <>
              <label className={fieldClass}>Minimum business days<Input type="number" min={0} value={Number.isNaN(line.leadDays.minimum) ? "" : line.leadDays.minimum} onChange={e => patchLine(line.id, { leadDays: { ...line.leadDays!, minimum: e.target.valueAsNumber } })} /></label>
              <label className={fieldClass}>Maximum business days<Input type="number" min={0} value={Number.isNaN(line.leadDays.maximum) ? "" : line.leadDays.maximum} onChange={e => patchLine(line.id, { leadDays: { ...line.leadDays!, maximum: e.target.valueAsNumber } })} /></label>
            </>}
            <label className={fieldClass}>Internal note<Input value={line.internalNote} maxLength={300} onChange={e => patchLine(line.id, { internalNote: e.target.value })} /></label>
            <label className={fieldClass}>Client-facing name<Input value={line.clientLabel ?? ""} maxLength={100} onChange={e => patchLine(line.id, { clientLabel: e.target.value || null })} /><span className="text-muted-foreground">Leave blank to omit this line.</span></label>
          </div>
          <Button type="button" variant="ghost" className="mt-3" size="sm" disabled={draft.lines.length === 1} onClick={() => setDraft({ ...draft, lines: draft.lines.filter(item => item.id !== line.id) })}>Remove line</Button>
        </details>;
      })}
    </section>
    <details className="rounded-md border p-3">
      <summary className="cursor-pointer">Dated exchange rates</summary>
      <div className="mt-3 space-y-3">
        <p className="text-xs text-muted-foreground">Reporting currency per unit of supplier currency. An absent rate leaves a line unpriced.</p>
        {draft.exchangeRates.map((rate, index) => <div key={index} className="grid gap-2 sm:grid-cols-2">
          {(["from", "rate", "date", "source"] as const).map(field => <label key={field} className={fieldClass}>
            {({ from: "Supplier currency", rate: "Conversion rate", date: "Rate date", source: "Internal rate source" })[field]}
            <Input type={field === "date" ? "date" : "text"} value={rate[field]} onChange={e => setDraft({ ...draft,
              exchangeRates: draft.exchangeRates.map((entry, i) => i === index ? { ...entry, [field]: field === "from" ? e.target.value.toUpperCase() : e.target.value } : entry),
            })} />
          </label>)}
          <Button type="button" variant="ghost" size="sm" onClick={() => setDraft({ ...draft, exchangeRates: draft.exchangeRates.filter((_, i) => i !== index) })}>Remove rate</Button>
        </div>)}
        <Button type="button" variant="outline" size="sm" disabled={draft.exchangeRates.length >= 20} onClick={() => setDraft({ ...draft, exchangeRates: [...draft.exchangeRates, { from: "", rate: "", date: now(), source: "" }] })}>Add exchange rate</Button>
      </div>
    </details>
    <p aria-live="polite" className="text-sm">Estimate total · {totals?.total ? `${totals.total} ${draft.currency}` : "Unpriced"}{totals?.delta && ` · Revision delta ${totals.delta} ${draft.currency}`}</p>
    {(invalid || save.isError) && <p role="alert" className="text-sm text-destructive">{invalid || "Could not save the estimate. Your edits are still here."}</p>}
    <div className="flex flex-wrap gap-2">
      <Button type="submit" disabled={save.isPending}>{save.isPending ? "Saving…" : "Save estimate version"}</Button>
      <Button type="button" variant="outline" onClick={cancel}>Cancel</Button>
    </div>
  </form>;
}

type Listing = { versions: { id: string; label: string; asOf: string | null }[]; cursor: string | null };

function ProjectEstimateWorkspace({ projectId }: { projectId: string }) {
  const client = useQueryClient();
  const endpoint = `/api/projects/${projectId}/estimates`;
  const [version, setVersion] = useState("");
  const [edit, setEdit] = useState<"new" | EstimateVersion | null>(null);
  const [archived, setArchived] = useState(false);
  const move = useMutation({
    mutationFn: ({ id, back }: { id: string; back: boolean }) => apiRequest(back ? "DELETE" : "POST", `${endpoint}/${id}/archive`),
    onSuccess: () => { setVersion(""); void client.invalidateQueries({ queryKey: [endpoint] }); },
  });
  const history = useInfiniteQuery({
    queryKey: [endpoint, archived], initialPageParam: "",
    queryFn: async ({ pageParam, signal }) => {
      const query = new URLSearchParams({ ...(archived ? { archived: "true" } : {}), ...(pageParam ? { cursor: pageParam } : {}) }).toString();
      const response = await fetch(query ? `${endpoint}?${query}` : endpoint, { credentials: "include", signal });
      if (!response.ok) throw new Error("Could not load estimate versions");
      return response.json() as Promise<Listing>;
    },
    getNextPageParam: last => last.cursor ?? undefined,
  });
  const resolved = useQuery<EstimateVersion>({ queryKey: [`${endpoint}/${version}`], enabled: !!version });
  const source = resolved.data?.estimate.previousId;
  const previous = useQuery<EstimateVersion>({ queryKey: [`${endpoint}/${source}`], enabled: !!source });
  const versions = history.data?.pages.flatMap(page => page.versions) ?? [];
  const selected = resolved.data;
  const summary = selected && estimateSummary(selected.estimate, previous.data?.estimate);
  const publicView = selected && clientEstimate(selected.estimate);
  return <section aria-labelledby="project-estimate-title" data-testid="project-estimate-workspace" className="min-h-0 flex-1 overflow-y-auto">
    <div className="mx-auto w-full max-w-4xl space-y-6 p-4 sm:p-8">
    <Link href={`/projects/${projectId}`} className="inline-flex min-h-10 items-center text-sm underline underline-offset-4">Back to project</Link>
    <h1 id="project-estimate-title" className="font-serif text-3xl">Project estimates</h1>
    <p className="max-w-prose text-sm text-muted-foreground">Save supplier terms and lead times as separate versions. Client files include only the lines you name for handoff.</p>
    {history.isPending && <p role="status">Loading estimate versions…</p>}
    {history.isError && <div role="alert" className="space-y-2"><p>Estimate versions are unavailable.</p><Button type="button" variant="outline" onClick={() => void history.refetch()}>Retry</Button></div>}
    {!edit && history.isSuccess && <div className="flex flex-wrap items-end gap-2">
      {versions.length > 0 && <label className={fieldClass}>Saved version
        <select className={selectClass} value={version} onChange={e => setVersion(e.target.value)}>
          <option value="">Choose a saved version</option>
          {versions.map(item => <option key={item.id} value={item.id}>{item.label} · {item.asOf}</option>)}
          {version && selected && !versions.some(item => item.id === version) && <option value={version}>{selected.estimate.label} · {selected.estimate.asOf}</option>}
        </select>
      </label>}
      {history.hasNextPage && <Button type="button" variant="outline" disabled={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>Load more versions</Button>}
      <Button type="button" onClick={() => setEdit("new")}>New estimate</Button>
      <Button type="button" variant="ghost" aria-pressed={archived} onClick={() => { setVersion(""); move.reset(); setArchived(!archived); }}>Archived</Button>
    </div>}
    {!edit && history.isSuccess && !versions.length && !history.hasNextPage && <p className="text-sm text-muted-foreground">{archived ? "No archived estimates." : "No saved estimates for this project."}</p>}
    {!edit && move.isSuccess && !version && <p role="status" className="flex flex-wrap items-center gap-2 text-sm">{move.variables.back ? "Restored." : "Archived. It is kept, and off this list."}
      {!move.variables.back && <Button type="button" variant="outline" size="sm" disabled={move.isPending} onClick={() => move.mutate({ id: move.variables.id, back: true })}>Undo</Button>}</p>}
    {!edit && move.isError && <p role="alert" className="text-sm text-destructive">The estimate could not be {move.variables.back ? "restored" : "archived"}. Try again.</p>}
    {edit && <EstimateEditor projectId={projectId} endpoint={endpoint} base={edit === "new" ? undefined : edit} cancel={() => setEdit(null)} saved={created => {
      client.setQueryData([`${endpoint}/${created.id}`], created);
      void client.invalidateQueries({ queryKey: [endpoint] });
      setArchived(false);
      move.reset();
      setVersion(created.id);
      setEdit(null);
    }} />}
    {!edit && version && resolved.isPending && <p role="status">Opening saved estimate…</p>}
    {!edit && resolved.isError && <p role="alert">This estimate version could not be opened.</p>}
    {!edit && selected && summary && publicView && <article className="space-y-4 border-t pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-serif text-2xl">{selected.estimate.label}</h2>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={() => setEdit(selected)}>Revise estimate</Button>
          <Button type="button" variant="outline" disabled={move.isPending} onClick={() => move.mutate({ id: selected.id, back: archived })}>{archived ? "Restore" : "Archive"}</Button>
        </div>
      </div>
      <p className="text-sm">As of {selected.estimate.asOf} · Total {summary.total ?? "Unpriced"} {selected.estimate.currency} · {leadText(summary.lead)}</p>
      {summary.delta && <p className="text-sm">Revision delta {summary.delta} {selected.estimate.currency}</p>}
      <ul className="divide-y text-sm">
        {selected.estimate.lines.map((line, index) => <li className="flex flex-wrap justify-between gap-2 py-2" key={line.id}>
          <span>{line.label}{line.method && ` · ${line.method}`}{previous.data && ` · ${summary.changes[index].change}`}</span>
          <span>{summary.rows[index].amount ?? "Unpriced"} · {rowStatus(summary.rows[index].status)}</span>
        </li>)}
      </ul>
      {selected.estimate.take && <p className="text-sm"><Link className="underline underline-offset-4" href={`/studio/${selected.estimate.take.sceneId}?take=${encodeURIComponent(selected.estimate.take.takeId)}`}>Open the take these pieces come from</Link></p>}
      <EstimateDecisions key={selected.id} endpoint={`${endpoint}/${selected.id}/decisions`} estimate={selected.estimate} />
      <details className="rounded-md border p-3">
        <summary className="cursor-pointer">Client handoff preview</summary>
        <div className="mt-3 space-y-3 text-sm">
          <p>{publicView.leadAssumption}</p>
          <ul className="space-y-1">{publicView.rows.map((line, i) => <li key={i}>{line.item} · {line.quantity} {line.unit} · {line.amount ?? "Unpriced"} · {leadText(line.lead)}</li>)}</ul>
          <p>Client total · {publicView.total ?? "Unpriced"} {publicView.currency}</p>
          {publicView.rows.length ? <div className="flex flex-wrap gap-2">
            {["pdf", "csv"].map(format => <Button key={format} variant="outline" asChild size="sm"><a href={`${endpoint}/${selected.id}/handoff/${format}`}>Download {format.toUpperCase()}</a></Button>)}
          </div> : <p>No lines are selected for sharing.</p>}
          {publicView.rows.length > 0 && <EstimateLinks key={selected.id} endpoint={`${endpoint}/${selected.id}`} missing={archived ? "Restore this estimate to share it." : undefined} />}
        </div>
      </details>
    </article>}
    </div>
  </section>;
}
const rowStatus = (status: string) => status === "priced" ? "Priced" : status;

export default function ProjectEstimates() {
  const [, params] = useRoute("/projects/:id/estimates");
  return params?.id ? <ProjectEstimateWorkspace key={params.id} projectId={params.id} /> : null;
}
