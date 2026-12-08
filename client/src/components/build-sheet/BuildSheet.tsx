/**
 * Build sheet (#24): a workshop drawing for one set piece. Available only for
 * exact geometry; a generated object shows the blocked state and offers
 * "Rebuild as exact geometry". Lengths are stored in metres; metric workshop labels use mm, imperial labels use feet and inches.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { formatWorkshop, formatArea, useDisplayUnits } from "@/lib/units";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LengthInput } from "@/components/ui/length-input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { registerShortcut, useShortcut } from "@/lib/shortcuts";
import type { SceneObject } from "@shared/scene";

interface Part {
  partNo: number;
  name: string;
  quantity: number;
  lengthM: number;
  widthM: number;
  thicknessM: number;
  material: string;
  notes: string;
}
interface Dim {
  key: string;
  label: string;
  valueM: number;
  checked: boolean;
  checkedBy: string | null;
  checkedAt: string | null;
}
interface Prim {
  name: string;
  center: { x: number; y: number; z: number };
  size: { width: number; depth: number; height: number };
}
type ObjectSummary = Pick<SceneObject, "id" | "name" | "kind" | "provenance" | "size">;
export interface ReadySheet {
  state: "ready";
  object: ObjectSummary;
  scene: { id: string; title: string; revision: number };
  piece: {
    id: string;
    name: string;
    template: string;
    sourceText: string;
    fidelity: "exact" | "visual_only";
    dateDrawn: string;
  };
  takeName: string | null;
  scale: string;
  overall: { width: number; depth: number; height: number };
  profile: Array<[number, number]>;
  primitives: Prim[];
  parts: Part[];
  dimensions: Dim[];
  uncheckedCount: number;
  totals: { sheetAreaM2: number; sheets: number; sheetSize: string; sheetDimensionsM?: {length:number; width:number}; weightKg: number };
  step: { available: true; format: string; units: string; note: string } | { available: false; reason: string };
}
export type Sheet =
  | ReadySheet
  | { state: "blocked" | "unavailable"; reason: string; object: ObjectSummary };

export interface BuildSheetProps {
  sceneId: string;
  /** The piece to draw; null shows the "No piece selected" state. */
  objectId: string | null;
  /** Pieces the in-sheet picker offers (the scene's non-part objects). */
  pieces?: ObjectSummary[];
  /** Switch the sheet to another piece without closing it. */
  onSelectPiece?: (objectId: string) => void;
  /** Called after a rebuild changed the scene, so the Studio can refetch. */
  onSceneChanged?: () => void;
}

type ExportFormat = "pdf" | "csv" | "step";
type ExportState = { status: "running" } | { status: "failed"; message: string };
const EXPORT_LABELS: Record<ExportFormat, string> = { pdf: "Drawing (PDF)", csv: "Cut list (CSV)", step: "Solid (STEP)" };
const CERTIFICATION = "Not structurally certified · not fabrication-approved";

const provenance = (f: "exact" | "visual_only") => (f === "exact" ? "exact" : "visual only");

export function BuildSheet(props: BuildSheetProps) {
  const { sceneId, objectId, pieces, onSelectPiece } = props;
  return (
    <div className="text-sm">
      {pieces && onSelectPiece && <PiecePicker pieces={pieces} objectId={objectId} onSelect={onSelectPiece} />}
      {objectId ? (
        // A mutation's callbacks must keep the object and cache key it started with.
        <BuildSheetSession key={JSON.stringify([sceneId, objectId])} {...props} objectId={objectId} />
      ) : (
        <div className="space-y-2 p-4" data-testid="build-sheet-empty">
          <h2 className="text-base font-semibold">No piece selected</h2>
          <p className="text-muted-foreground">
            Build sheets exist only for exact or parametric pieces. Generated pieces show why they are blocked and can be
            rebuilt as exact geometry.
          </p>
        </div>
      )}
    </div>
  );
}

/** Switch pieces without closing the sheet; each piece keeps its own checks. */
function PiecePicker({ pieces, objectId, onSelect }: { pieces: ObjectSummary[]; objectId: string | null; onSelect: (id: string) => void }) {
  const ref = useRef<HTMLSelectElement>(null);
  useShortcut({ id: "build-sheet-piece", label: "Build sheet: pick a piece", key: "p", run: focusPicker });
  function focusPicker() { ref.current?.focus(); }
  const current = pieces.find((p) => p.id === objectId);
  return (
    <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2">
      <Label htmlFor="build-sheet-piece">Piece</Label>
      <kbd className="text-[10px] text-muted-foreground" aria-hidden>P</kbd>
      <select
        id="build-sheet-piece"
        ref={ref}
        aria-keyshortcuts="P"
        className="rounded border bg-background px-2 py-1 text-sm"
        value={objectId ?? ""}
        disabled={!pieces.length}
        onChange={(e) => e.target.value && onSelect(e.target.value)}
      >
        <option value="" disabled>{pieces.length ? "Choose a piece" : "No pieces in this scene"}</option>
        {pieces.map((p) => (
          <option key={p.id} value={p.id}>{`${p.name} · ${p.provenance}`}</option>
        ))}
      </select>
      {current && <ProvenanceTag value={current.provenance} />}
    </div>
  );
}

function fileNameFrom(res: Response, fallback: string) {
  const match = /filename="?([^";]+)"?/i.exec(res.headers.get("Content-Disposition") ?? "");
  return match?.[1] ?? fallback;
}

async function errorText(res: Response) {
  const text = await res.text().catch(() => "");
  try {
    const body = JSON.parse(text) as { error?: string };
    if (body.error) return body.error;
  } catch { /* not JSON */ }
  return text.trim() || `HTTP ${res.status}`;
}

/** Fetch one workshop file, report progress and failures in the sheet, then save it. */
function useSheetExports(base: string, pieceName: string) {
  const [exports, setExports] = useState<Partial<Record<ExportFormat, ExportState>>>({});
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);
  const run = async (format: ExportFormat) => {
    setExports((e) => ({ ...e, [format]: { status: "running" } }));
    let next: ExportState | undefined;
    try {
      const res = await fetch(`${base}.${format}`, { credentials: "include" });
      if (!res.ok) throw new Error(await errorText(res));
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileNameFrom(res, `${pieceName}.${format}`);
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch (e) {
      next = { status: "failed", message: e instanceof Error ? e.message : "Export failed" };
    }
    if (!mounted.current) return;
    setExports((e) => {
      const copy = { ...e };
      if (next) copy[format] = next;
      else delete copy[format];
      return copy;
    });
  };
  return { exports, run };
}

function BuildSheetSession({ sceneId, objectId, onSceneChanged }: BuildSheetProps & { objectId: string }) {
  useDisplayUnits();
  const client = useQueryClient();
  const key = ["/api/scenes", sceneId, "objects", objectId, "build-sheet"];
  const query = useQuery<Sheet>({ queryKey: key, staleTime: 0 });
  const base = `/api/scenes/${sceneId}/objects/${objectId}/build-sheet`;
  const check = useMutation({
    mutationFn: async (d: { key: string; checked: boolean }) =>
      (await apiRequest("PATCH", `${base}/dimensions/${d.key}`, { checked: d.checked })).json(),
    onSuccess: (sheet: Sheet) => client.setQueryData(key, sheet),
  });
  const sheetExports = useSheetExports(base, query.data?.state === "ready" ? query.data.piece.name : "build-sheet");
  const failedExport = (Object.keys(sheetExports.exports) as ExportFormat[]).find((f) => sheetExports.exports[f]?.status === "failed");
  const retryExport = useRef<() => void>(() => {});
  retryExport.current = () => { if (failedExport) void sheetExports.run(failedExport); };
  useEffect(() => {
    if (!failedExport) return;
    return registerShortcut({ id: "build-sheet-retry-export", label: "Build sheet: retry export", key: "shift+r", run: () => retryExport.current() });
  }, [failedExport]);
  if (query.isLoading)
    return <p className="p-4 text-sm text-muted-foreground" role="status">Drawing build sheet…</p>;
  if (query.error || !query.data)
    return (
      <p className="p-4 text-sm text-destructive" role="alert">
        Could not load the build sheet: {query.error instanceof Error ? query.error.message : "unknown error"}
        <Button variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>Retry build sheet</Button>
      </p>
    );
  const sheet = query.data;
  if (sheet.state !== "ready")
    return (
      <Blocked
        sheet={sheet}
        base={base}
        onRebuilt={(next) => {
          client.setQueryData(key, next);
          void client.invalidateQueries({ queryKey: ["/api/scenes", sceneId] });
          onSceneChanged?.();
        }}
      />
    );
  return (
    <div className="grid gap-4 p-4 text-sm lg:grid-cols-[1fr_320px]" data-testid="build-sheet">
      <div className="space-y-4">
        <header className="flex flex-wrap items-center gap-2">
          <h2 className="text-base font-semibold">Build sheet · {sheet.piece.name}</h2>
          <ProvenanceTag value={provenance(sheet.piece.fidelity)} />
          <span className="text-xs text-muted-foreground">
            {sheet.uncheckedCount} unchecked dimension{sheet.uncheckedCount === 1 ? "" : "s"}
          </span>
        </header>
        <div className="grid gap-3 md:grid-cols-3">
          <View title="Front"><Orthographic sheet={sheet} view="front" /></View>
          <View title="Side"><Orthographic sheet={sheet} view="side" /></View>
          <View title="Plan"><Orthographic sheet={sheet} view="plan" /></View>
          <View title="Isometric"><Isometric sheet={sheet} /></View>
          <View title="Exploded" wide><Exploded parts={sheet.parts} /></View>
        </div>
        {check.error && <p role="alert" className="text-destructive">Could not save dimension check: {check.error.message}</p>}
        <CutList sheet={sheet} />
        <Dimensions
          sheet={sheet}
          pending={check.isPending}
          saving={check.isPending ? check.variables?.key : undefined}
          failed={check.isError ? check.variables?.key : undefined}
          onRetry={() => check.variables && check.mutate(check.variables)}
          onCheck={(d, checked) => check.mutate({ key: d.key, checked })}
        />
        <div className="flex flex-wrap gap-2" aria-label="Build sheet exports" role="group">
          {(["pdf", "csv", "step"] as const).map((format) => {
            if (format === "step" && !sheet.step.available)
              return <Button key={format} variant="outline" size="sm" disabled title={sheet.step.reason}>STEP unavailable</Button>;
            const running = sheetExports.exports[format]?.status === "running";
            return (
              <Button key={format} variant="outline" size="sm" disabled={running} aria-busy={running} onClick={() => void sheetExports.run(format)}>
                {running ? `Exporting ${EXPORT_LABELS[format]}…` : EXPORT_LABELS[format]}
              </Button>
            );
          })}
        </div>
        {(Object.keys(sheetExports.exports) as ExportFormat[]).map((format) => {
          const state = sheetExports.exports[format];
          if (state?.status === "running")
            return <p key={format} role="status" className="text-xs text-muted-foreground">Exporting {EXPORT_LABELS[format]}…</p>;
          if (state?.status === "failed")
            return (
              <p key={format} role="alert" className="flex flex-wrap items-center gap-2 text-xs text-destructive">
                Export failed: {EXPORT_LABELS[format]}. {state.message}. The piece and sheet are kept.
                <Button variant="outline" size="sm" aria-keyshortcuts="Shift+R" onClick={() => void sheetExports.run(format)}>Retry {EXPORT_LABELS[format]}</Button>
              </p>
            );
          return null;
        })}
        <p className="text-xs text-muted-foreground">STEP: {sheet.step.available ? sheet.step.note : sheet.step.reason}</p>
      </div>
      <aside className="space-y-4">
        <TitleBlock sheet={sheet} />
        <SourcePanel text={sheet.piece.sourceText} />
      </aside>
    </div>
  );
}

function View({ title, children, wide }: { title: string; children: ReactNode; wide?: boolean }) {
  return (
    <figure className={`rounded border p-2 ${wide ? "md:col-span-2" : ""}`}>
      <figcaption className="mb-1 font-mono text-[11px] uppercase text-muted-foreground">{title}</figcaption>
      {children}
    </figure>
  );
}

function dimText(sheet: ReadySheet, key: string) {
  const d = sheet.dimensions.find((x) => x.key === key);
  return d ? `${formatWorkshop(d.valueM)}${d.checked ? "" : " *"}` : "";
}

/** Front, side or plan at a common pixel scale, dimensions in display units (* = unchecked). */
function Orthographic({ sheet, view }: { sheet: ReadySheet; view: "front" | "side" | "plan" }) {
  const { width: W, depth: D, height: H } = sheet.overall;
  const [w, h] = view === "front" ? [W, H] : view === "side" ? [D, H] : [W, D];
  const pad = 28,
    k = 180 / Math.max(W, D, H);
  const vw = w * k + pad * 2,
    vh = h * k + pad * 2;
  const ys = Array.from(new Set(sheet.profile.map(([, y]) => y))).filter((y) => y > 1e-9 && y < H - 1e-9);
  const zs = Array.from(new Set(sheet.profile.map(([z]) => z))).filter((z) => z > 1e-9 && z < D - 1e-9);
  const X = (v: number) => pad + v * k,
    Y = (v: number) => pad + (h - v) * k;
  const horizontal = view === "side" ? "overall_depth" : "overall_width";
  const vertical = view === "plan" ? "overall_depth" : "overall_height";
  return (
    <svg viewBox={`0 0 ${vw} ${vh}`} className="w-full" role="img" aria-label={`${view} view`}>
      {view === "side" ? (
        <polygon points={sheet.profile.map(([z, y]) => `${X(z)},${Y(y)}`).join(" ")} fill="none" stroke="currentColor" />
      ) : (
        <rect x={X(0)} y={Y(h)} width={w * k} height={h * k} fill="none" stroke="currentColor" />
      )}
      {view === "front" && ys.map((y) => <line key={y} x1={X(0)} x2={X(W)} y1={Y(y)} y2={Y(y)} stroke="currentColor" strokeOpacity={0.5} />)}
      {view === "plan" && zs.map((z) => <line key={z} x1={X(0)} x2={X(W)} y1={Y(z)} y2={Y(z)} stroke="currentColor" strokeOpacity={0.5} />)}
      <text x={vw / 2} y={vh - 8} textAnchor="middle" fontSize={11} fill="currentColor">{dimText(sheet, horizontal)}</text>
      <text x={10} y={vh / 2} fontSize={11} fill="currentColor" transform={`rotate(-90 10 ${vh / 2})`} textAnchor="middle">
        {dimText(sheet, vertical)}
      </text>
    </svg>
  );
}

function Isometric({ sheet }: { sheet: ReadySheet }) {
  const c = Math.cos(Math.PI / 6),
    s = Math.sin(Math.PI / 6);
  const k = 120 / Math.max(sheet.overall.width, sheet.overall.depth, sheet.overall.height);
  const p = (x: number, y: number, z: number) => [(x - z) * c * k, -(y + (x + z) * s) * k];
  const lines: Array<[number[], number[]]> = [];
  for (const b of sheet.primitives) {
    const xs = [b.center.x - b.size.width / 2, b.center.x + b.size.width / 2];
    const ys = [b.center.y - b.size.height / 2, b.center.y + b.size.height / 2];
    const zs = [b.center.z - b.size.depth / 2, b.center.z + b.size.depth / 2];
    for (const y of ys) for (const z of zs) lines.push([p(xs[0], y, z), p(xs[1], y, z)]);
    for (const x of xs) for (const z of zs) lines.push([p(x, ys[0], z), p(x, ys[1], z)]);
    for (const x of xs) for (const y of ys) lines.push([p(x, y, zs[0]), p(x, y, zs[1])]);
  }
  const all = lines.flat();
  const minX = Math.min(...all.map((q) => q[0])) - 8,
    minY = Math.min(...all.map((q) => q[1])) - 8,
    maxX = Math.max(...all.map((q) => q[0])) + 8,
    maxY = Math.max(...all.map((q) => q[1])) + 8;
  return (
    <svg viewBox={`${minX} ${minY} ${maxX - minX} ${maxY - minY}`} className="w-full" role="img" aria-label="isometric view">
      {lines.map(([a, b], i) => (
        <line key={i} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke="currentColor" strokeWidth={0.8} />
      ))}
    </svg>
  );
}

function Exploded({ parts }: { parts: Part[] }) {
  const longest = Math.max(...parts.map((p) => p.lengthM), 0.001);
  let x = 4;
  const items = parts.map((p) => {
    const w = Math.max((p.lengthM / longest) * 120, 10),
      h = Math.min(Math.max((p.widthM / longest) * 120, 6), 90);
    const item = { p, x, w, h };
    x += w + 16;
    return item;
  });
  return (
    <svg viewBox={`0 0 ${Math.max(x, 50)} 120`} className="w-full" role="img" aria-label="exploded view">
      {items.map(({ p, x, w, h }) => (
        <g key={p.partNo}>
          <rect x={x} y={20} width={w} height={h} fill="none" stroke="currentColor" />
          <circle cx={x + 7} cy={10} r={7} fill="none" stroke="currentColor" />
          <text x={x + 7} y={13.5} fontSize={9} textAnchor="middle" fill="currentColor">{p.partNo}</text>
          <text x={x + 18} y={13.5} fontSize={9} fill="currentColor">×{p.quantity}</text>
        </g>
      ))}
    </svg>
  );
}

function CutList({ sheet }: { sheet: ReadySheet }) {
  return (
    <table className="w-full border-collapse text-xs" aria-label="Cut list">
      <thead>
        <tr className="border-b text-left text-muted-foreground">
          <th className="py-1">No</th><th>Name</th><th>Qty</th><th>Length × width × thickness</th><th>Material</th><th>Notes</th>
        </tr>
      </thead>
      <tbody>
        {sheet.parts.map((p) => (
          <tr key={p.partNo} className="border-b">
            <td className="py-1 font-mono">{p.partNo}</td>
            <td>{p.name}</td>
            <td className="font-mono">{p.quantity}</td>
            <td className="font-mono">
              {formatWorkshop(p.lengthM)} × {formatWorkshop(p.widthM)} × {formatWorkshop(p.thicknessM)}
            </td>
            <td>{p.material}</td>
            <td className="text-muted-foreground">{p.notes}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <td colSpan={6} className="pt-2">
            Total sheet material {formatArea(sheet.totals.sheetAreaM2)} ({sheet.totals.sheets} × {sheet.totals.sheetDimensionsM ? `${formatWorkshop(sheet.totals.sheetDimensionsM.length)} × ${formatWorkshop(sheet.totals.sheetDimensionsM.width)}` : sheet.totals.sheetSize}) ·
            Estimated weight {sheet.totals.weightKg} kg
          </td>
        </tr>
      </tfoot>
    </table>
  );
}

function Dimensions({
  sheet,
  onCheck,
  onRetry,
  pending,
  saving,
  failed,
}: {
  sheet: ReadySheet;
  pending: boolean;
  saving?: string;
  failed?: string;
  onRetry: () => void;
  onCheck: (d: Dim, checked: boolean) => void;
}) {
  return (
    <fieldset className="space-y-1">
      <legend className="mb-1 text-xs font-medium">Dimensions · a person checks each one (* = unchecked)</legend>
      {sheet.dimensions.map((d) => (
        <div key={d.key} className="flex flex-wrap items-center gap-2">
          <label className={`flex min-h-6 items-center gap-2 ${d.checked ? "" : "text-amber-500"}`}>
            <Checkbox checked={d.checked} disabled={pending} onCheckedChange={(v) => onCheck(d, v === true)} aria-label={`${d.label} checked`} />
            <span className="w-40">{d.label}</span>
            <span className="font-mono">{formatWorkshop(d.valueM)}</span>
            <span className="text-xs">{d.checked ? `checked ${d.checkedAt?.slice(0, 10) ?? ""}` : "unchecked *"}</span>
          </label>
          {saving === d.key && <span role="status" className="text-xs text-muted-foreground">saving…</span>}
          {failed === d.key && (
            <>
              <span className="text-xs text-destructive">save failed · still {d.checked ? "checked" : "unchecked"}</span>
              <Button variant="ghost" size="sm" onClick={onRetry} aria-label={`Retry ${d.label} check`}>Retry</Button>
            </>
          )}
        </div>
      ))}
      <p className="text-xs text-muted-foreground">
        A check records that a person measured the value. It is not a structural certification or fabrication approval. A
        failed save leaves the check as it was.
      </p>
    </fieldset>
  );
}

function TitleBlock({ sheet }: { sheet: ReadySheet }) {
  const rows: Array<[string, ReactNode]> = [
    ["Scene", sheet.scene.title],
    ["Piece", sheet.piece.name],
    ["Date drawn", sheet.piece.dateDrawn],
    ["Scale", sheet.scale],
    ["Take", sheet.takeName ?? ""],
    ["Geometry", <ProvenanceTag key="p" value={provenance(sheet.piece.fidelity)} />],
  ];
  return (
    <dl className="grid grid-cols-[90px_1fr] border text-xs" aria-label="Title block">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="border-b px-2 py-1 text-muted-foreground">{k}</dt>
          <dd className="border-b px-2 py-1">{v}</dd>
        </div>
      ))}
      <div className="col-span-2 px-2 py-1 font-mono text-[11px] uppercase text-amber-500">{CERTIFICATION}</div>
    </dl>
  );
}

function SourcePanel({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const copy = async () => {
    setCopied(false);
    setCopyError(false);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch { setCopyError(true); }
  };
  const copyRef = useRef(copy);
  copyRef.current = copy;
  useEffect(
    () => registerShortcut({ id: "build-sheet-copy-source", label: "Build sheet: copy parametric source", key: "y", run: () => void copyRef.current() }),
    [],
  );
  return (
    <section aria-label="Parametric source">
      <div className="mb-1 flex items-center justify-between">
        <h3 className="text-xs font-medium">Parametric source</h3>
        <Button variant="ghost" size="sm" title="Copy (Y)" aria-keyshortcuts="Y" onClick={() => void copy()}>
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      {copyError && <p role="alert">Clipboard unavailable. Select the source below to copy it.</p>}
      <pre tabIndex={0} aria-label="Parametric source" className="max-h-80 overflow-auto rounded bg-muted p-2 font-mono text-[11px]" data-testid="build-sheet-source">{text}</pre>
    </section>
  );
}

function Blocked({
  sheet,
  base,
  onRebuilt,
}: {
  sheet: Exclude<Sheet, ReadySheet>;
  base: string;
  onRebuilt: (sheet: Sheet) => void;
}) {
  const units = useDisplayUnits();
  const [open, setOpen] = useState(false);
  const size = sheet.object.size;
  const [form, setForm] = useState({
    width: size.width,
    depth: size.depth,
    height: size.height,
    steps: 3,
    treadDepth: Math.min(0.3, size.depth / 4),
    riserHeight: Math.min(0.2, size.height / 3),
    thickness: 0.018,
  });
  const [error, setError] = useState("");
  const rebuildButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  useEffect(() => {
    if (!open && returnFocus.current) {
      returnFocus.current = false;
      rebuildButton.current?.focus();
    }
  }, [open]);
  const canOpen = sheet.state === "blocked" && !open;
  useEffect(() => {
    if (!canOpen) return;
    return registerShortcut({ id: "build-sheet-rebuild", label: "Build sheet: rebuild as exact geometry", key: "shift+r", run: () => setOpen(true) });
  }, [canOpen]);
  const rebuild = useMutation({
    mutationFn: async () => {
      const { width, depth, height, ...rest } = form;
      const res = await fetch(`${base}/rebuild-exact`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ size: { width, depth, height }, ...rest }),
      });
      const body = await res.json();
      if (!res.ok) {
        const details = Array.isArray(body.details) ? body.details.map((d: { message: string }) => d.message).join("; ") : "";
        throw new Error([body.error, details].filter(Boolean).join(": "));
      }
      return body as Sheet;
    },
    onSuccess: onRebuilt,
    onError: (e) => setError(e instanceof Error ? e.message : "Rebuild refused"),
  });
  const field = (key: keyof typeof form, label: string, step = 0.001) => (
    <div className="space-y-1">
      <Label htmlFor={`bs-${key}`}>{key === 'steps' ? label : `${label} (${units === 'imperial' ? 'ft & in' : 'm'})`}</Label>
      {key !== 'steps' ? <LengthInput id={`bs-${key}`} value={form[key]} min={Number.MIN_VALUE} onCommit={v => setForm(f => ({...f,[key]:v}))} /> : <Input
        id={`bs-${key}`}
        type="number"
        step={step}
        value={form[key]}
        onChange={(e) =>
          setForm((f) => ({ ...f, [key]: Number(e.target.value) }))
        }
      />}
    </div>
  );
  return (
    <div className="space-y-3 p-4 text-sm" data-testid="build-sheet-blocked">
      <div className="flex items-center gap-2">
        <h2 className="text-base font-semibold">Build sheet · {sheet.object.name}</h2>
        <ProvenanceTag value={sheet.object.provenance} />
      </div>
      <p role="status">{sheet.reason}</p>
      {canOpen && (
        <Button ref={rebuildButton} title="Rebuild as exact geometry (⇧R)" aria-keyshortcuts="Shift+R" onClick={() => setOpen(true)}>
          Rebuild as exact geometry
        </Button>
      )}
      {open && (
        <form
          className="grid max-w-md grid-cols-2 gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            setError("");
            rebuild.mutate();
          }}
        >
          {field("width", "Overall width", 1)}
          {field("depth", "Overall depth", 1)}
          {field("height", "Overall height", 1)}
          {field("steps", "Number of steps", 1)}
          {field("treadDepth", "Tread depth", 1)}
          {field("riserHeight", "Riser height", 1)}
          {field("thickness", "Material thickness", 1)}
          <div className="col-span-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!(form.steps > 0) || rebuild.isPending}
              onClick={() =>
                setForm((f) => (f.steps > 0 ? { ...f, riserHeight: f.height / f.steps, treadDepth: f.depth / f.steps } : f))
              }
            >
              Derive riser and tread from steps
            </Button>
          </div>
          <div className="col-span-2 space-y-2">
            {/* A template rebuild has no provider call, so it costs 0 credits (#9). */}
            <p className="font-mono text-xs text-muted-foreground" role="status">
              Estimate · free (0 credits; template rebuild, no provider call)
            </p>
            {error && <p className="text-destructive" role="alert">{error}</p>}
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="ghost"
                disabled={rebuild.isPending}
                onClick={() => {
                  setError("");
                  returnFocus.current = true;
                  setOpen(false);
                }}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={rebuild.isPending}>
                {rebuild.isPending ? "Rebuilding…" : "Replace with exact stepped platform"}
              </Button>
            </div>
          </div>
        </form>
      )}
    </div>
  );
}

export default BuildSheet;
