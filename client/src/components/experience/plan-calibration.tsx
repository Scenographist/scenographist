/**
 * Manual calibration of a venue plan (#558): two scale references, then a
 * checkpoint the fit never sees. The plan file is read in this browser and is
 * not uploaded; the scene keeps its name, fingerprint and the marked positions.
 */
import { useEffect, useId, useRef, useState, type MouseEvent } from "react";
import type { Scene, SceneOp } from "@shared/scene";
import type { Vec2 } from "@shared/lens/geometry";
import {
  buildCalibration, calibrationDraftOf, draftPoint, emptyCalibrationDraft, measureOnPlan, recheckDraft, rectangle,
  redeclareDraft, sameCalibration, type CalibrationDraft, type Confidence, type DraftReference, type SiteUnit,
} from "@shared/lens/experience/calibration-draft";
import { venueCalibrationOf, venueCalibrationOp } from "@shared/lens/experience/venue-calibration";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { formatLength } from "@/lib/units";

type PlanFile = { id: string; sha256: string; url: string; width: number; height: number };
type Pair = { x: string; z: string };
type Target = 0 | 1 | 2 | "corner1" | "corner2" | "from" | "to";

const control = "block h-8 w-full rounded border bg-background px-1";
const confidenceWord: Record<Confidence, string> = { measured: "Measured", inferred: "Inferred", unobserved: "Not observed" };
const blank: Pair = { x: "", z: "" };
const mm = (metres: number) => `${Number((metres * 1000).toFixed(3)).toLocaleString("en-US", { maximumFractionDigits: 3 })} mm`;

function restore(key: string, scene: Scene): CalibrationDraft {
  const saved = venueCalibrationOf(scene);
  const start = saved ? calibrationDraftOf(saved) : emptyCalibrationDraft();
  try {
    const kept = JSON.parse(sessionStorage.getItem(key) ?? "null");
    return Array.isArray(kept?.references) && kept.references.length === 3 && Array.isArray(kept.regions) ? { ...start, ...kept } : start;
  } catch {
    return start;
  }
}

/** Show pixels, never the file itself: an SVG opened in its own tab could run
 * its scripts as this app. Positions keep the file's own size. */
async function redraw(image: HTMLImageElement): Promise<Blob | null> {
  const scale = Math.min(1, 4096 / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  try {
    canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
  } catch {
    return null; // Some pictures can't be redrawn; positions can still be typed.
  }
}

async function readPlan(file: File): Promise<PlanFile> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  const sha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  const plan = { id: file.name.trim().slice(0, 160) || "Plan", sha256, url: "", width: 0, height: 0 };
  if (!file.type.startsWith("image/")) return plan;
  const url = URL.createObjectURL(file);
  const image = new Image();
  const loaded = await new Promise<boolean>(resolve => {
    image.onload = () => resolve(image.naturalWidth > 0 && image.naturalHeight > 0);
    image.onerror = () => resolve(false);
    image.src = url;
  });
  const { naturalWidth: width, naturalHeight: height } = image;
  const picture = loaded && Math.max(width, height) <= 10_000 ? await redraw(image) : null;
  URL.revokeObjectURL(url);
  return picture ? { ...plan, url: URL.createObjectURL(picture), width, height } : plan;
}

function PlanDrawing({ draft, plan, corners, line, onPlace }: {
  draft: CalibrationDraft; plan: PlanFile | null; corners: [Pair, Pair]; line: [Pair, Pair]; onPlace: (point: Vec2) => void;
}) {
  const id = useId();
  const refs = draft.references.map(row => ({ id: row.id, at: draftPoint(row.planX, row.planZ) }));
  const [c1, c2] = corners.map(pair => draftPoint(pair.x, pair.z)), [from, to] = line.map(pair => draftPoint(pair.x, pair.z));
  const points = [...refs.map(ref => ref.at), c1, c2, from, to, ...draft.regions.flatMap(region => region.outline)].filter((p): p is Vec2 => !!p);
  const hasImage = !!plan?.url;
  if (!hasImage && !points.length) return <p className="rounded border p-4 text-muted-foreground">No plan picture. Positions can still be typed.</p>;
  const xs = points.map(p => p.x), zs = points.map(p => p.z);
  const spread = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs), 1e-3);
  const box = hasImage ? { x: 0, z: 0, width: plan.width, height: plan.height }
    : { x: Math.min(...xs) - spread * 0.15, z: Math.min(...zs) - spread * 0.15, width: Math.max(...xs) - Math.min(...xs) + spread * 0.3, height: Math.max(...zs) - Math.min(...zs) + spread * 0.3 };
  const size = Math.max(box.width, box.height) / 60;
  function place(event: MouseEvent<SVGSVGElement>) {
    if (!hasImage) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    onPlace({
      x: Math.round(box.x + (event.clientX - rect.left) / rect.width * box.width),
      z: Math.round(box.z + (event.clientY - rect.top) / rect.height * box.height),
    });
  }
  const label = "pointer-events-none fill-foreground stroke-background font-mono [paint-order:stroke]";
  return (
    <svg role="img" aria-labelledby={`${id}-title`} onClick={place} viewBox={`${box.x} ${box.z} ${box.width} ${box.height}`}
      className={`block rounded border bg-background ${hasImage ? "cursor-crosshair" : ""}`}
      style={{ aspectRatio: `${box.width} / ${box.height}`, width: `min(100%, calc(60vh * ${box.width / box.height}))` }}>
      <title id={`${id}-title`}>{`Plan with ${refs.filter(ref => ref.at).length} of 3 positions marked and ${draft.regions.length} areas`}</title>
      <defs>
        <pattern id={`${id}-inferred`} width={size} height={size} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2={size} stroke="currentColor" strokeWidth={size / 4} />
        </pattern>
        <pattern id={`${id}-unobserved`} width={size} height={size} patternUnits="userSpaceOnUse">
          <circle cx={size / 2} cy={size / 2} r={size / 6} fill="currentColor" />
        </pattern>
      </defs>
      {hasImage && <image href={plan.url} width={plan.width} height={plan.height} />}
      {draft.regions.map(region => {
        const measured = region.confidence === "measured";
        return (
          <g key={region.id} className={measured ? "text-primary" : "text-muted-foreground"}>
            <polygon points={region.outline.map(p => `${p.x},${p.z}`).join(" ")} stroke="currentColor" strokeWidth={2} vectorEffect="non-scaling-stroke"
              strokeDasharray={measured ? undefined : region.confidence === "inferred" ? "8 4" : "2 4"}
              fill={measured ? "currentColor" : `url(#${id}-${region.confidence})`} fillOpacity={measured ? 0.12 : 0.7} />
            <text x={region.outline.reduce((sum, p) => sum + p.x, 0) / region.outline.length} y={region.outline.reduce((sum, p) => sum + p.z, 0) / region.outline.length}
              textAnchor="middle" fontSize={size * 2} strokeWidth={size / 2} className={label}>{region.id.replace(/^Area /, "")}</text>
          </g>
        );
      })}
      {c1 && c2 && <polygon points={rectangle(c1, c2).map(p => `${p.x},${p.z}`).join(" ")} fill="none" stroke="currentColor" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" className="text-foreground" />}
      {/* Two strokes keep the line visible on light and dark plans. */}
      {from && to && ["stroke-background", "stroke-foreground"].map((tone, i) => (
        <line key={tone} x1={from.x} y1={from.z} x2={to.x} y2={to.z} strokeWidth={i ? 2 : 6} vectorEffect="non-scaling-stroke" className={tone} />
      ))}
      {[c1, c2, from, to].map((p, i) => p && <circle key={i} cx={p.x} cy={p.z} r={size / 2} className="fill-foreground stroke-background" />)}
      {refs.map(({ id: name, at }, i) => at && (
        <g key={name} className="text-primary">
          {i < 2 ? <circle cx={at.x} cy={at.z} r={size} fill="none" stroke="currentColor" strokeWidth={3} vectorEffect="non-scaling-stroke" />
            : <rect x={at.x - size} y={at.z - size} width={size * 2} height={size * 2} fill="none" stroke="currentColor" strokeWidth={3} vectorEffect="non-scaling-stroke" transform={`rotate(45 ${at.x} ${at.z})`} />}
          <text x={at.x + size * 1.6} y={at.z - size} fontSize={size * 2.4} strokeWidth={size / 2} className={label}>{["A", "B", "Check"][i]}</text>
        </g>
      ))}
    </svg>
  );
}

function Calibration({ scene, onEdit, disabled }: { scene: Scene; onEdit: (ops: SceneOp[]) => void; disabled: boolean }) {
  const key = `scenographist:plan-calibration:${scene.id}`;
  const [draft, setDraft] = useState(() => restore(key, scene));
  const [plan, setPlan] = useState<PlanFile | null>(null);
  const [incoming, setIncoming] = useState<PlanFile | null>(null);
  const [checked, setChecked] = useState(draft.declared);
  const [target, setTarget] = useState<Target>(0);
  const [corners, setCorners] = useState<[Pair, Pair]>([blank, blank]);
  const [confidence, setConfidence] = useState<Confidence>("unobserved");
  const [line, setLine] = useState<[Pair, Pair]>([blank, blank]);
  const [error, setError] = useState("");
  const drawing = useRef<HTMLDivElement>(null);
  const reading = useRef(0);
  const urls = useRef(new Set<string>());
  const saved = venueCalibrationOf(scene);
  const built = buildCalibration(draft);
  const result = checked ? built.result : undefined;
  const isSaved = sameCalibration(saved, built.input);

  useEffect(() => () => { reading.current++; urls.current.forEach(url => URL.revokeObjectURL(url)); }, []);

  function change(next: CalibrationDraft, keepResult = false) {
    setDraft(next);
    if (!keepResult) setChecked(false);
    setError("");
    try { sessionStorage.setItem(key, JSON.stringify(next)); } catch { /* The form still works without storage. */ }
  }
  function setReference(index: 0 | 1 | 2, patch: Partial<DraftReference>) {
    const references = draft.references.map((row, i) => i === index ? { ...row, ...patch } : row) as CalibrationDraft["references"];
    change({ ...draft, references });
  }

  async function choose(file: File | undefined) {
    if (!file) return;
    const mine = ++reading.current;
    setError("");
    try {
      const next = await readPlan(file);
      if (mine !== reading.current) { URL.revokeObjectURL(next.url); return; }
      if (next.url) urls.current.add(next.url);
      if (!draft.source) {
        change({ ...draft, source: { id: next.id, sha256: next.sha256, revision: 1, surveyedOn: "" } });
        setPlan(next);
      } else if (draft.source.sha256 === next.sha256) {
        setPlan(next);
        setIncoming(null);
      } else setIncoming(next);
    } catch {
      if (mine === reading.current) setError("The browser couldn't read that file. Your entries are kept. Choose it again, or use a copy.");
    }
  }
  function recheck() {
    if (!incoming) return;
    change(recheckDraft(draft, { id: incoming.id, sha256: incoming.sha256 }));
    setPlan(incoming);
    setIncoming(null);
    setCorners([blank, blank]);
    setLine([blank, blank]);
    setTarget(0);
  }

  function place({ x, z }: Vec2) {
    const pair = { x: String(x), z: String(z) };
    if (typeof target === "number") setReference(target, { planX: pair.x, planZ: pair.z });
    else if (target === "corner1") { setCorners([pair, corners[1]]); setTarget("corner2"); }
    else if (target === "corner2") setCorners([corners[0], pair]);
    else if (target === "from") { setLine([pair, line[1]]); setTarget("to"); }
    else setLine([line[0], pair]);
  }
  function check() {
    if (!built.result) { setError(built.error); return; }
    change({ ...draft, declared: true }, true);
    setChecked(true);
  }
  function addArea() {
    const [a, b] = corners.map(pair => draftPoint(pair.x, pair.z));
    if (!a || !b || a.x === b.x || a.z === b.z) { setError("Mark two opposite corners of the area."); return; }
    let n = draft.regions.length + 1;
    while (draft.regions.some(region => region.id === `Area ${n}`)) n++;
    change({ ...draft, regions: [...draft.regions, { id: `Area ${n}`, confidence, outline: rectangle(a, b) }] });
    setCorners([blank, blank]);
  }

  const [from, to] = line.map(pair => draftPoint(pair.x, pair.z));
  const measured = result && draft.source && from && to ? measureOnPlan(result, draft.source, from, to) : null;
  const accepted = result?.registration === "within-tolerance";

  const placer = (value: Target, name: string) => plan?.url && (
    <Button type="button" size="sm" variant="outline" aria-pressed={target === value} aria-label={`Place ${name} on the plan`}
      onClick={() => { setTarget(value); drawing.current?.scrollIntoView?.({ block: "nearest" }); }}>
      {target === value ? "Click the plan" : "Place"}
    </Button>
  );
  const number = (label: string, value: string, onChange: (value: string) => void) => (
    <label className="block min-w-0">
      {label}
      <Input inputMode="decimal" className="h-8 text-xs" value={value} onChange={event => onChange(event.target.value)} />
    </label>
  );
  const pair = (name: string, value: Pair, set: (value: Pair) => void, at: Target) => (
    <div className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
      {number(`${name}: across`, value.x, x => set({ ...value, x }))}
      {number(`${name}: down`, value.z, z => set({ ...value, z }))}
      {placer(at, name)}
    </div>
  );

  return (
    <div className="grid min-w-0 gap-4 text-xs lg:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="min-w-0 space-y-3 lg:sticky lg:top-0 lg:self-start" ref={drawing}>
        <label className="block">
          {draft.source && !plan ? `Plan file (choose ${draft.source.id} again to see it)` : "Plan file"}
          <input type="file" accept="image/*,application/pdf" className="mt-1 block w-full"
            onChange={event => { void choose(event.target.files?.[0]); event.target.value = ""; }} />
        </label>
        <p className="text-muted-foreground">The file stays on this device. The scene saves its name, fingerprint and your marks.</p>
        {incoming && (
          <div role="alert" className="space-y-2 rounded border border-destructive p-3">
            <p>! {incoming.id} is a different scan from the one you marked. Its positions and areas have to be checked again.</p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" onClick={recheck}>Recheck with this scan</Button>
              <Button type="button" size="sm" variant="outline" onClick={() => setIncoming(null)}>Keep the earlier scan</Button>
            </div>
          </div>
        )}
        {draft.source && <PlanDrawing draft={draft} plan={plan} corners={corners} line={line} onPlace={place} />}
        {draft.regions.length > 0 && <p>Solid: measured. Striped: inferred. Dotted: not observed.</p>}
        {draft.source && plan && !plan.url && <p>This file can't be shown here. Type its positions instead.</p>}
        {draft.source && <p className="text-muted-foreground">{draft.source.id} · scan {draft.source.revision} · fingerprint {draft.source.sha256.slice(0, 12)}</p>}
      </div>

      <div className="min-w-0 space-y-4">
      {draft.source && (
        <form className="min-w-0 space-y-4" noValidate onSubmit={event => { event.preventDefault(); check(); }}>
          <fieldset disabled={draft.declared} className="space-y-2">
            <legend className="font-medium">1. What you need</legend>
            <label className="block">Measurements are for
              <Input className="h-8 text-xs" maxLength={160} value={draft.purpose} onChange={event => change({ ...draft, purpose: event.target.value })} />
            </label>
            {number("Largest error allowed (mm)", draft.toleranceMm, toleranceMm => change({ ...draft, toleranceMm }))}
          </fieldset>
          {draft.declared && (
            <Button type="button" size="sm" variant="ghost" onClick={() => change(redeclareDraft(draft))}>Change these and measure the checkpoint again</Button>
          )}
          <fieldset className="space-y-3">
            <legend className="font-medium">2. Two references and a checkpoint</legend>
            <p className="text-muted-foreground">Measure all three on site from the same corner. The checkpoint only tests the result, so keep it off the line from A to B.</p>
            <div className="grid grid-cols-2 gap-2">
              <label className="block">Survey date
                <Input type="date" className="h-8 text-xs" value={draft.source.surveyedOn}
                  onChange={event => change({ ...draft, source: { ...draft.source!, surveyedOn: event.target.value } })} />
              </label>
              <label className="block">Site unit
                <select className={control} value={draft.siteUnit} onChange={event => change({ ...draft, siteUnit: event.target.value as SiteUnit })}>
                  {["m", "cm", "mm", "ft", "in"].map(unit => <option key={unit}>{unit}</option>)}
                </select>
              </label>
            </div>
            {draft.references.map((row, i) => {
              const index = i as 0 | 1 | 2;
              return (
                <div key={row.id} role="group" aria-label={row.id} className="space-y-1 border-t pt-2">
                  <p>{["○ ", "○ ", "◇ "][i]}{row.id}</p>
                  {pair(`${row.id} on plan`, { x: row.planX, z: row.planZ }, value => setReference(index, { planX: value.x, planZ: value.z }), index)}
                  <div className="grid grid-cols-2 gap-2">
                    {number(`${row.id} on site: across (${draft.siteUnit})`, row.siteX, siteX => setReference(index, { siteX }))}
                    {number(`${row.id} on site: down (${draft.siteUnit})`, row.siteZ, siteZ => setReference(index, { siteZ }))}
                  </div>
                </div>
              );
            })}
          </fieldset>
          <details className="space-y-3 border-t pt-2">
            <summary className="cursor-pointer font-medium">3. Areas ({draft.regions.length})</summary>
            <p className="text-muted-foreground">Only a measured area can give a length. It needs a reference or the checkpoint inside it.</p>
            <ul className="space-y-2">
              {draft.regions.map(region => (
                <li key={region.id} className="flex items-end gap-2">
                  <label className="min-w-0 flex-1">{region.id}
                    <select className={control} value={region.confidence} onChange={event => change({ ...draft, regions: draft.regions.map(row =>
                      row.id === region.id ? { ...row, confidence: event.target.value as Confidence } : row) })}>
                      {Object.entries(confidenceWord).map(([value, word]) => <option key={value} value={value}>{word}</option>)}
                    </select>
                  </label>
                  <Button type="button" size="sm" variant="ghost" aria-label={`Remove ${region.id}`}
                    onClick={() => change({ ...draft, regions: draft.regions.filter(row => row.id !== region.id) })}>Remove</Button>
                </li>
              ))}
            </ul>
            {pair("First corner", corners[0], value => setCorners([value, corners[1]]), "corner1")}
            {pair("Opposite corner", corners[1], value => setCorners([corners[0], value]), "corner2")}
            <label className="block">New area is
              <select className={control} value={confidence} onChange={event => setConfidence(event.target.value as Confidence)}>
                {Object.entries(confidenceWord).map(([value, word]) => <option key={value} value={value}>{word}</option>)}
              </select>
            </label>
            <Button type="button" size="sm" variant="outline" disabled={draft.regions.length >= 64} onClick={addArea}>Add area</Button>
          </details>
          <Button type="submit" size="sm">Check calibration</Button>
        </form>
      )}

      <div className="min-w-0 space-y-3">
        {error && <p role="alert" className="text-destructive">{error}</p>}
        <div role="status">
          {result && <p className="text-sm">{accepted ? "✓ Good enough to measure" : "✕ Rejected for measuring"}. The checkpoint is off by {mm(result.checkpoint.errorM)}; you allowed {mm(result.toleranceM)}.</p>}
        </div>
        {result && (
          <section aria-label="Calibration result" className="space-y-3">
            <p className="text-muted-foreground">References A and B always fit, because they set the scale. Only the checkpoint tests the plan.</p>
            {accepted ? (
              <details className="space-y-2">
                <summary className="cursor-pointer">Measure on the plan</summary>
                {pair("From", line[0], value => setLine([value, line[1]]), "from")}
                {pair("To", line[1], value => setLine([line[0], value]), "to")}
                <p role="status">{measured && (measured.reason ?? `Length: ${formatLength(measured.metres!, undefined, 3)}`)}</p>
              </details>
            ) : <p>Check the three readings, or use the plan as a picture only.</p>}
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={draft.visuallyAccepted} onChange={event => change({ ...draft, visuallyAccepted: event.target.checked }, true)} />
              It looks right as a picture. This doesn't allow measuring.
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" disabled={disabled || isSaved || (!accepted && !draft.visuallyAccepted)}
                onClick={() => onEdit([venueCalibrationOp(built.input!)])}>
                {accepted ? "Save calibration" : "Save as picture only"}
              </Button>
              <span role="status">{isSaved ? "Saved in this scene" : "Not saved"}</span>
            </div>
          </section>
        )}
        {saved && !isSaved && (
          <p>The scene still holds {saved.source.id}, scan {saved.source.revision}.{" "}
            <Button type="button" size="sm" variant="ghost" onClick={() => {
              const back = calibrationDraftOf(saved);
              if (plan && plan.sha256 !== back.source!.sha256) setPlan(null);
              change(back, true);
              setChecked(true);
            }}>Go back to it</Button>
          </p>
        )}
      </div>
      </div>
    </div>
  );
}

export function PlanCalibration(props: { scene: Scene; onEdit: (ops: SceneOp[]) => void; disabled: boolean }) {
  const saved = venueCalibrationOf(props.scene);
  return (
    <section className="space-y-2 border-t pt-3" aria-label="Venue plan">
      {saved && <p>{saved.registration === "within-tolerance" ? "✓ Plan calibrated for measuring" : "✕ Plan is a picture only"} · {saved.source.id}, scan {saved.source.revision}</p>}
      <Dialog>
        <DialogTrigger asChild><Button type="button" size="sm" variant="outline">Calibrate venue plan</Button></DialogTrigger>
        <DialogContent className="max-h-[92dvh] max-w-5xl overflow-y-auto font-mono">
          <DialogHeader>
            <DialogTitle className="font-serif text-2xl font-normal">Calibrate venue plan</DialogTitle>
            <DialogDescription>Set the scale with two references, then test it with a checkpoint.</DialogDescription>
          </DialogHeader>
          <Calibration key={props.scene.id} {...props} />
        </DialogContent>
      </Dialog>
    </section>
  );
}
