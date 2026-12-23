/**
 * Fit check for one saved CAD part (#571): will it come out of the sheet, join,
 * turn on the way in, and leave room for the tool? Changes nothing in the scene.
 */
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { FabricationInput } from "@shared/native-cad/fabrication";
import {
  emptyFitDraft, fieldLabel, fitChecks, fitRows, fitVerdict, partEnvelope, sheetPlacement,
  type EvidenceGroup, type FabricationReport, type FitDraft, type FitRow, type NumberField, type RowState,
} from "@shared/native-cad/fabrication-review";
import type { SavedCadParams } from "@shared/native-cad/saved";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiRequest } from "@/lib/queryClient";

type Result = { checks: FabricationInput; report: FabricationReport; evidence: FitDraft["evidence"]; recipeSha256: string };

const mark: Record<RowState, string> = { fits: "✓", conflict: "✕", verify: "?" };
const stateWord: Record<RowState, string> = { fits: "Fits on paper", conflict: "Conflict", verify: "Verify on site" };
const evidenceWord = { measured: "Measured", assumed: "Assumed", missing: "Missing" } as const;
const select = "block h-8 w-full rounded border bg-background px-1";

function readDraft(key: string): FitDraft {
  const empty = emptyFitDraft();
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? "null");
    return saved && typeof saved === "object" ? { ...empty, ...saved, evidence: { ...empty.evidence, ...saved.evidence } } : empty;
  } catch {
    return empty;
  }
}

function SheetDrawing({ result }: { result: Result }) {
  const title = useId();
  const { size } = result.checks.stock;
  const part = sheetPlacement(result.checks, result.report);
  const width = Math.max(size.width, part.width + part.trim * 2), length = Math.max(size.length, part.length + part.trim * 2);
  const pad = Math.max(width, length) * 0.02;
  const fits = result.report.nominalRotations.length > 0;
  return (
    <svg role="img" aria-labelledby={title} className="h-36 w-full rounded border bg-background"
      viewBox={`${-pad} ${-pad} ${width + pad * 2} ${length + pad * 2}`}>
      <title id={title}>{`Part on sheet ${result.checks.stock.id}, turned ${part.angle} degrees. ${fits ? "It stays inside the sheet." : "It does not fit the sheet."}`}</title>
      <rect width={size.width} height={size.length} fill="none" stroke="currentColor" className="text-muted-foreground" vectorEffect="non-scaling-stroke" />
      <rect x={part.trim} y={part.trim} width={part.width} height={part.length} fill="currentColor" fillOpacity={0.15} stroke="currentColor"
        className={fits ? "text-primary" : "text-destructive"} strokeDasharray={fits ? undefined : "5 3"} strokeWidth={2} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function Checklist({ name, revision, result, rows, sequence }: {
  name: string; revision: number; result: Result; rows: FitRow[]; sequence: string;
}) {
  const { component, stock } = result.checks;
  const measure = [
    ["Part width", component.size.width], ["Part length", component.size.length], ["Part thickness", component.size.thickness],
    ["Sheet width", stock.size.width], ["Sheet length", stock.size.length], ["Sheet thickness", stock.size.thickness],
  ] as const;
  const cell = "border border-black p-1 text-left align-top";
  return createPortal(
    <section className="fit-checklist" aria-label="Second-operator checklist">
      <h1 className="text-xl">Second-operator checklist: {name}</h1>
      <p>Scene revision {revision} · CAD recipe {result.recipeSha256.slice(0, 12)} · Sheet {stock.id}{sequence.trim() && ` · Assembly step ${sequence.trim()}`}</p>
      <p>Physical result: pending until every line is measured and signed. All sizes in millimetres.</p>
      <table className="my-3 w-full border-collapse">
        <thead><tr>{["Measure", "Expected", "Observed"].map(head => <th key={head} className={cell}>{head}</th>)}</tr></thead>
        <tbody>{measure.map(([label, value]) => (
          <tr key={label}><th scope="row" className={cell}>{label}</th><td className={cell}>{value}</td><td className={cell} /></tr>
        ))}</tbody>
      </table>
      <table className="my-3 w-full border-collapse">
        <thead><tr>{["Check", "On paper", "Inputs", "Observed by second operator"].map(head => <th key={head} className={cell}>{head}</th>)}</tr></thead>
        <tbody>{rows.map(row => (
          <tr key={row.group}><th scope="row" className={cell}>{row.label}</th><td className={cell}>{stateWord[row.state]}. {row.detail}</td>
            <td className={cell}>{evidenceWord[row.evidence]}</td><td className={cell} /></tr>
        ))}</tbody>
      </table>
      <p>First operator ____________________ Date __________</p>
      <p>Second operator __________________ Date __________</p>
    </section>,
    document.body,
  );
}

export function FabricationFitCheck({ sceneId, objectId, name, revision, saved }: {
  sceneId: string; objectId: string; name: string; revision: number; saved: SavedCadParams;
}) {
  const key = `scenographist:fit-check:${sceneId}:${objectId}`;
  const [draft, setDraft] = useState(() => readDraft(key));
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const request = useRef(0);
  const part = partEnvelope(saved.recipe);
  // A result describes one recipe. Never show it beside a changed part.
  const current = result?.recipeSha256 === saved.recipeSha256 ? result : null;
  const rows = current ? fitRows(current.checks, current.report, current.evidence) : [];
  const verdict = current ? fitVerdict(rows) : null;

  useEffect(() => () => { request.current++; }, []);

  function change(next: FitDraft) {
    request.current++;
    setDraft(next);
    setResult(null);
    setBusy(false);
    setError("");
    try { sessionStorage.setItem(key, JSON.stringify(next)); } catch { /* The form still works without storage. */ }
  }

  async function check() {
    if (!part) return;
    const built = fitChecks(draft, part, objectId);
    if (!built.checks) { setError(built.error); return; }
    const mine = ++request.current;
    setBusy(true);
    setError("");
    try {
      const response = await apiRequest("POST", `/api/scenes/${sceneId}/cad-parts/fabrication-check`, { spec: saved.recipe, checks: built.checks });
      const report: FabricationReport = await response.json();
      if (mine === request.current) setResult({ checks: built.checks, report, evidence: draft.evidence, recipeSha256: saved.recipeSha256 });
    } catch {
      if (mine === request.current) setError("The check could not run. Your entries are kept. Try again.");
    } finally {
      if (mine === request.current) setBusy(false);
    }
  }

  const number = (field: NumberField, unit = "mm") => (
    <label className="block" key={field}>
      {fieldLabel(field)}{unit && ` (${unit})`}
      <Input inputMode="decimal" className="h-8 text-xs" value={draft[field]} onChange={event => change({ ...draft, [field]: event.target.value })} />
    </label>
  );
  const words = (field: "stockId" | "densitySource", label: string) => (
    <label className="block">
      {label}
      <Input className="h-8 text-xs" maxLength={150} value={draft[field]} onChange={event => change({ ...draft, [field]: event.target.value })} />
    </label>
  );
  const grain = (field: "partGrain" | "stockGrain", label: string) => (
    <label className="block">
      {label}
      <select className={select} value={draft[field]} onChange={event => change({ ...draft, [field]: event.target.value })}>
        <option value="none">No grain</option>
        <option value="width">Along width</option>
        <option value="length">Along length</option>
      </select>
    </label>
  );
  const evidence = (group: EvidenceGroup, label: string) => (
    <label className="block">
      {label}
      <select className={select} value={draft.evidence[group]}
        onChange={event => change({ ...draft, evidence: { ...draft.evidence, [group]: event.target.value } as FitDraft["evidence"] })}>
        <option value="assumed">Assumed</option>
        <option value="measured">Measured</option>
      </select>
    </label>
  );
  const group = (title: string, fields: React.ReactNode) => (
    <fieldset className="grid grid-cols-2 items-end gap-2 border-t pt-2">
      <legend className="pr-2 font-medium">{title}</legend>
      {fields}
    </fieldset>
  );

  return (
    <details className="space-y-3 border-t pt-3 text-xs">
      <summary className="cursor-pointer font-medium">Fit check</summary>
      {!part ? <p>This recipe makes several pieces. Fit check covers one part at a time, so save each piece as its own part.</p> : (
        <form className="space-y-3" noValidate onSubmit={event => { event.preventDefault(); void check(); }}>
          <p>Part from CAD: {part.width} × {part.length} × {part.thickness} mm (width × length × thickness)</p>
          {evidence("part", "Part size is")}
          {group("Sheet", <>
            {words("stockId", "Sheet name")}{evidence("stock", "Sheet size is")}
            {number("stockWidth")}{number("stockLength")}{number("stockThickness")}{number("cut")}
          </>)}
          <details className="space-y-3">
            <summary className="cursor-pointer">Tolerances, joint, route and tools</summary>
            {group("Tolerance and grain", <>
              {number("partTolerance", "± mm")}{number("stockTolerance", "± mm")}
              {grain("partGrain", "Part grain")}{grain("stockGrain", "Sheet grain")}
              <label className="col-span-2 flex items-center gap-2">
                <input type="checkbox" checked={draft.mayTurn} onChange={event => change({ ...draft, mayTurn: event.target.checked })} />
                Part may be turned 90° on the sheet
              </label>
            </>)}
            {group("Joint", <>{number("gap")}{number("gapMinimum")}{number("gapMinus")}{number("gapPlus")}{evidence("joint", "Joint is")}</>)}
            {group("Route in", <>
              {number("turnWidth")}{number("turnLength")}{number("packedWidth")}{number("packedLength")}{evidence("turn", "Turn space is")}
              <p className="text-muted-foreground">Leave packed size blank if the part travels unpacked.</p>
            </>)}
            {group("Fastener", <>{number("toolClear")}{number("toolNeeded")}{number("toolDepth")}{number("toolDepthNeeded")}{evidence("tool", "Tool access is")}</>)}
            {group("Weight and order", <>{number("density", "kg/m³")}{words("densitySource", "Density source")}{evidence("density", "Density is")}{number("sequence", "")}</>)}
          </details>
          <Button type="submit" size="sm" disabled={busy}>{busy ? "Checking…" : "Check fit"}</Button>
        </form>
      )}
      {error && <p role="alert" className="text-destructive">{error}</p>}
      <div role="status">
        {verdict && <p className="text-sm">{mark[verdict.state]} {verdict.label}{verdict.first && `. First conflict: ${verdict.first.label}`}</p>}
      </div>
      {current && verdict && (
        <section aria-label="Fit check result" className="space-y-2">
          <SheetDrawing result={current} />
          <ul className="space-y-2">
            {rows.map(row => (
              <li key={row.group}>
                <p>{mark[row.state]} {row.label}: {stateWord[row.state]} · {evidenceWord[row.evidence]}</p>
                <p className="text-muted-foreground">{row.detail}</p>
              </li>
            ))}
          </ul>
          <p>{current.report.mass
            ? `Weight ${current.report.mass.kg.toFixed(2)} kg · ${evidenceWord[current.report.mass.evidence]} density, ${current.report.mass.source}`
            : "Weight: density is missing"}</p>
          <p className="text-muted-foreground">Calculated only. Measure the real part before relying on it.</p>
          <Button type="button" size="sm" variant="outline" onClick={() => window.print()}>Print checklist</Button>
          <Checklist name={name} revision={revision} result={current} rows={rows} sequence={draft.sequence} />
        </section>
      )}
    </details>
  );
}
