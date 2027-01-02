/**
 * Takes panel (#10): a version tree with branches, a contact sheet rendered
 * from one stored camera, the scene's history, and a compare view with a plan, a
 * wipe and a tinted overlay over a list of differences. Opened from the top bar,
 * with t, or from the command palette.
 */
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as THREE from "three";
import type { Scene } from "@shared/scene";
import { CAD_KIND } from "@shared/native-cad/saved";
import { FROZEN_STEP_MAX_DEFINITIONS, FROZEN_STEP_MAX_OCCURRENCES, stepPartEligibility } from "@shared/native-cad/step-handoff";
import {
  describeDifference,
  diffScenes,
  LENGTH_TOLERANCE,
  summarise,
  takesSettings,
  workingSceneDiffers,
  type Take,
  type TakeDifference,
} from "@shared/takes";
import { apiRequest } from "@/lib/queryClient";
import { serverReason as reasonText } from "@/lib/request-reason";
import { focusFirstOf } from "@/lib/return-focus";
import { sceneOutboxes } from "@/lib/scene-outbox";
import { registerShortcut } from "@/lib/shortcuts";
import { formatLength } from "@/lib/units";
import { postAsset } from "@/lib/post-asset";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { AfterClose } from "@/components/ui/after-close";
import { Button } from "@/components/ui/button";
import { StatusLabel } from "@/components/ui/status-label";
import { Input } from "@/components/ui/input";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Viewport, type ViewportExtras } from "@/components/studio/viewport";
import { ComponentChanges, useComponentDelta } from "./component-changes";
import { PublishTake } from "./publish-take";
import { ReviewReturn } from "./review-return";
import { FrozenCells } from "./frozen-cells";
import { PlanCompare } from "./plan-compare";
import { SceneHistoryList } from "./scene-history";
import { SeparateDesign } from "./separate-design";
import { SightlineReviewPanel } from "./sightline-review";
import { StillRequest } from "./still-request";

const THUMB = { width: 320, height: 200 };
const assetUrl = (key: string) =>
  `/api/assets/${key.split("/").map(encodeURIComponent).join("/")}`;

interface TakeList {
  takes: Take[];
}

export function takeLink(sceneId: string, takeId: string) {
  return `${location.origin}/studio/${sceneId}?take=${encodeURIComponent(takeId)}`;
}

/**
 * Depth-first order with a branch column: the first child continues the line.
 * A later child starts a branch and names the take it branches from.
 */
export function takeTree(takes: Take[]) {
  const children = new Map<string | null, Take[]>();
  for (const t of takes) {
    const list = children.get(t.parentTakeId) ?? [];
    list.push(t);
    children.set(t.parentTakeId, list);
  }
  const byId = new Map(takes.map((t) => [t.id, t]));
  const out: { take: Take; column: number; branchFrom?: Take }[] = [];
  const walk = (parent: string | null, column: number) => {
    (children.get(parent) ?? []).forEach((take, i) => {
      const from = i > 0 && parent ? byId.get(parent) : undefined;
      out.push({ take, column: column + (i > 0 ? 1 : 0), ...(from ? { branchFrom: from } : {}) });
      walk(take.id, column + (i > 0 ? 1 : 0));
    });
  };
  walk(null, 0);
  // Orphans (parent deleted) still show.
  for (const t of takes) if (!out.some((o) => o.take.id === t.id)) out.push({ take: t, column: 0 });
  return out;
}

function useTake(id: string | null) {
  return useQuery<Take>({ queryKey: [`/api/takes/${id}`], enabled: !!id, staleTime: Infinity });
}

function NativeTakeTools({ takeId }: { takeId: string }) {
  const take = useTake(takeId);
  if (!take.data) return null;
  return <><NativeStepDownload take={take.data} /><FrozenCells take={take.data} /></>;
}

function NativeStepDownload({ take }: { take: Take }) {
  const source = useTake(take.id);
  const heading = useId();
  const refusal = useId();
  const sources = useRef<HTMLDetailsElement>(null);
  const sourceId = (objectId: string) => `${heading}-source-${objectId}`;
  const download = useMutation({
    mutationFn: async () => {
      const response = await apiRequest("GET", `/api/takes/${take.id}/native-cad/step`);
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = "frozen-native-assembly.zip";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
  });
  const parts = source.data?.snapshot?.objects.filter(object => object.visible && object.kind === CAD_KIND);
  if (!parts?.length) return null;
  const occurrences = parts.map(part => ({ part, eligibility: stepPartEligibility(part.params) }));
  const definitions = new Set<string>();
  for (const { eligibility } of occurrences)
    if (eligibility.eligible) definitions.add(eligibility.params.recipeSha256);
  const unsupported = occurrences.filter(({ eligibility }) => !eligibility.eligible);
  const blocked = unsupported.length > 0 || parts.length > FROZEN_STEP_MAX_OCCURRENCES || definitions.size > FROZEN_STEP_MAX_DEFINITIONS;
  return (
    <section aria-labelledby={heading} className="mt-2 space-y-2 rounded border bg-card p-3 text-xs">
      <h3 id={heading} className="font-serif text-lg">STEP handoff</h3>
      <p>Take {take.number} · Revision {take.sceneRevision}</p>
      <p>{parts.length} CAD {parts.length === 1 ? "occurrence" : "occurrences"} · {definitions.size} eligible {definitions.size === 1 ? "definition" : "definitions"}</p>
      <p className="text-muted-foreground">STEP assembly geometry in millimetres, Z up. The editable recipe and traceability manifest are separate files in the ZIP.</p>
      <p className="text-muted-foreground">Independent readback · Unreviewed for this take</p>
      {blocked && <div id={refusal} className="space-y-1">
        <p>Assembly download unavailable.</p>
        {unsupported.length > 0 && <ul className="list-disc pl-4">
          {unsupported.map(({ part, eligibility }) => !eligibility.eligible && <li key={part.id}>
            {part.name} <code className="break-all">({part.id})</code> · {eligibility.reason}
            {eligibility.featureIds && <Button type="button" variant="ghost" size="sm" className="min-h-11 px-2 sm:min-h-8"
              onClick={() => {
                if (sources.current) sources.current.open = true;
                document.getElementById(sourceId(part.id))?.focus();
              }}>View source<span className="sr-only"> for {part.name}</span></Button>}
          </li>)}
        </ul>}
        {parts.length > FROZEN_STEP_MAX_OCCURRENCES && <p>The take exceeds the {FROZEN_STEP_MAX_OCCURRENCES}-occurrence budget.</p>}
        {definitions.size > FROZEN_STEP_MAX_DEFINITIONS && <p>The take exceeds the {FROZEN_STEP_MAX_DEFINITIONS}-definition budget.</p>}
      </div>}
      <Button type="button" size="sm" className="min-h-11 sm:min-h-9" disabled={blocked || download.isPending}
        aria-describedby={blocked ? refusal : undefined} onClick={() => download.mutate()}>
        {download.isPending ? "Preparing STEP…" : "Download STEP package"}
      </Button>
      {download.error && <p role="alert">{serverReason(download.error)}</p>}
      <details ref={sources} className="border-t pt-2">
        <summary className="cursor-pointer" onKeyDown={event => { if (event.key === "Enter") event.stopPropagation(); }}>Source features</summary>
        <ul className="space-y-2 pt-2">
          {occurrences.map(({ part, eligibility }) => <li key={part.id} id={sourceId(part.id)} tabIndex={-1} className="focus-visible:outline focus-visible:outline-1 focus-visible:outline-ring">
            <p>{part.name} <code className="break-all">({part.id})</code></p>
            {eligibility.eligible || eligibility.featureIds
              ? <p className="break-words text-muted-foreground">{(eligibility.eligible ? eligibility.params.featureIds : eligibility.featureIds)?.join(", ")}</p>
              : <p className="text-muted-foreground">Source features unavailable</p>}
          </li>)}
        </ul>
      </details>
    </section>
  );
}

/** Renders one take's snapshot from the stored camera and attaches the PNG. */
function ThumbnailRenderer({ take, scene, onDone }: { take: Take; scene: Scene; onDone: () => void }) {
  const full = useTake(take.id);
  const camera = takesSettings(scene).camera;
  const done = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  // Closing the panel ends this render; the next open starts its own.
  useEffect(() => () => clearTimeout(timer.current), []);
  if (!full.data?.snapshot) return null;
  return (
    <div style={{ position: "fixed", left: -10000, top: 0, ...THUMB }} aria-hidden>
      <Viewport
        scene={full.data.snapshot}
        assetUrl={assetUrl}
        readOnly
        cameraPose={camera}
        onReady={(canvas) => {
          // Give stored models a moment to load before the capture.
          timer.current = setTimeout(() => {
            if (done.current) return;
            done.current = true;
            canvas.toBlob(async (blob) => {
              try {
                if (!blob) throw new Error("No image");
                const res = await postAsset(blob, "image/png");
                if (!res.ok) throw new Error(String(res.status));
                await apiRequest("PATCH", `/api/takes/${take.id}`, {
                  thumbnailKey: (await res.json()).key,
                });
              } catch {
                // The tile keeps its placeholder; the next panel open retries.
              } finally {
                onDone();
              }
            }, "image/png");
          }, 1500);
        }}
      />
    </div>
  );
}

function Tile({ take, selected, onToggle }: { take: Take; selected?: boolean; onToggle?: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={selected}
      aria-label={`Take ${take.number} · ${take.name}${take.current ? ", current" : ""}${take.approved ? ", approved" : ""}`}
      className={`border text-left text-[11px] font-mono ${selected ? "border-primary ring-1 ring-primary" : ""}`}
    >
      {take.thumbnailUrl ? (
        <img
          alt={`${take.name} thumbnail`}
          src={take.thumbnailUrl}
          width={THUMB.width}
          height={THUMB.height}
          className="w-full aspect-[8/5] object-cover"
        />
      ) : (
        <div className="w-full aspect-[8/5] bg-muted grid place-items-center text-muted-foreground">
          Rendering…
        </div>
      )}
      <span className="flex flex-wrap items-center gap-1 p-1">
        <span>
          Take {take.number} · {take.name}
        </span>
        {take.current && <StatusLabel className="border-primary text-primary">Current</StatusLabel>}
        {take.approved && <StatusLabel>Approved</StatusLabel>}
      </span>
    </button>
  );
}

/** Overlay tint per kind of difference; the legend uses the same values. */
export const differenceColours: Record<TakeDifference["kind"], number> = {
  moved: 0xe9c97c,
  resized: 0x7cc4e9,
  swapped: 0xc97ce9,
  added: 0x88e9bd,
  removed: 0xe97c7c,
};
const hex = (n: number) => `#${n.toString(16).padStart(6, "0")}`;

/** Tint the objects that differ between the two takes. */
function tintExtras(diff: TakeDifference[]): ViewportExtras {
  return ({ roots }) => {
    for (const d of diff) {
      const root = roots.get(d.objectId);
      root?.traverse((node) => {
        const mesh = node as THREE.Mesh;
        if (!mesh.isMesh) return;
        const material = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;
        if (material?.emissive) {
          mesh.material = material.clone();
          (mesh.material as THREE.MeshStandardMaterial).emissive.setHex(differenceColours[d.kind]);
          (mesh.material as THREE.MeshStandardMaterial).emissiveIntensity = 0.6;
        }
      });
    }
  };
}

const fine = (metres: number) => formatLength(metres, undefined, 2);
function differenceValue(d: TakeDifference) {
  if (d.kind === "moved")
    return [
      ...(d.distance! >= LENGTH_TOLERANCE ? [`Δ ${fine(d.distance!)} (x ${fine(d.delta!.x)}, y ${fine(d.delta!.y)}, z ${fine(d.delta!.z)})`] : []),
      ...(d.rotation ? [`turned ${(d.rotation.y || d.rotation.x || d.rotation.z).toFixed(1)}°`] : []),
    ].join(", ");
  if (d.kind === "resized")
    return `${fine(d.before!.width)} × ${fine(d.before!.depth)} × ${fine(d.before!.height)} → ${fine(d.after!.width)} × ${fine(d.after!.depth)} × ${fine(d.after!.height)}`;
  return "";
}

/** The working scene as one side of Compare, where the other sides are take ids. */
const NOW = "now";
type Side = Take | typeof NOW;
const sideId = (side: Side) => (side === NOW ? NOW : side.id);
const sideName = (side: Side) => (side === NOW ? "the scene as it is now" : `Take ${side.number}`);

const across = ({ width, depth, height }: Scene["bounds"]) => `${fine(width)} × ${fine(depth)} × ${fine(height)}`;
/** The scene's own size before and after, when it changed by as much as is listed. No object's difference holds it. */
const sizeChange = (a: Scene, b: Scene): [string, string] | null =>
  (["width", "depth", "height"] as const).some((k) => Math.abs(a.bounds[k] - b.bounds[k]) >= LENGTH_TOLERANCE) ? [across(a.bounds), across(b.bounds)] : null;

/**
 * What differs, in a sentence. "Only" and "nothing" are said when the two
 * documents prove it: the list leaves out small changes, finishes and settings.
 */
export function verdict(a: Scene, b: Scene, differences: TakeDifference[]): string {
  const names = new Map(differences.map((d) => [d.objectId, d.name]));
  const size = sizeChange(a, b);
  const rest = (s: Scene) => ({ ...s, ...(size ? { bounds: a.bounds } : {}), objects: s.objects.filter((o) => !names.has(o.id)) });
  const others = workingSceneDiffers(rest(a), rest(b));
  const small = `but something smaller or of another kind differs: a finish, a detail${size ? " or a setting" : ", a setting or the scene's size"}.`;
  // A rename saves no revision and a restore does not undo it, so no other difference holds it.
  const sized = (a.title === b.title ? "" : `The scene's name changed from “${a.title}” to “${b.title}”. `)
    + (size ? `The scene's size changed from ${size[0]} to ${size[1]} (width × depth × height). ` : "");
  if (!names.size) return sized ? `${sized}${others ? `No other change of 5 cm or more, ${small}` : "Nothing else differs."}` : others ? `No change of 5 cm or more, ${small}` : "Nothing differs.";
  const all = Array.from(names.values());
  const who = all.length > 3 ? `${all.length} pieces` : all.length > 1 ? `${all.slice(0, -1).join(", ")} and ${all[all.length - 1]}` : all[0];
  const verb = all.length === 1 ? "differs" : "differ";
  return sized + (others ? `${who} ${verb}. No other change of 5 cm or more, ${small}` : `${sized ? "Apart from that, only" : "Only"} ${who} ${verb}.`);
}

/** A compact picker for one side of Compare; the other side's choice is disabled. */
function SidePicker({
  side,
  value,
  other,
  takes,
  onChange,
}: {
  side: "A" | "B";
  value: string;
  other: string;
  takes: Take[];
  onChange: (id: string) => void;
}) {
  return (
    <label className="inline-flex items-center gap-1">
      <span className="text-muted-foreground">{side}</span>
      <select
        aria-label={`Take ${side}`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="min-h-11 max-w-[calc(100vw-5rem)] rounded-sm border bg-background px-1 font-mono text-xs sm:min-h-7"
      >
        {takes.map((t) => (
          <option key={t.id} value={t.id} disabled={t.id === other}>
            Take {t.number} · {t.name}
          </option>
        ))}
        <option value={NOW} disabled={other === NOW}>The scene as it is now</option>
      </select>
    </label>
  );
}

export function Compare({
  a,
  b,
  scene,
  takes,
  onPair,
  onShowObject,
  start = "wipe",
  unsaved,
  onClose,
}: {
  a: Side;
  b: Side;
  scene: Scene;
  /** With takes and onPair, Compare shows A and B pickers to change the pair in place. */
  takes?: Take[];
  onPair?: (a: string, b: string) => void;
  /** Selects a piece in the working scene. */
  onShowObject?: (objectId: string) => void;
  /** How it is drawn first. */
  start?: "plan" | "wipe";
  /** Why the scene on screen is not all saved; empty when it is. */
  unsaved?: string;
  onClose?: () => void;
}) {
  const [mode, setMode] = useState<"plan" | "wipe" | "overlay">(start),
    [split, setSplit] = useState(50);
  const idA = sideId(a), idB = sideId(b), live = a === NOW || b === NOW;
  const left = useTake(a === NOW ? null : idA),
    right = useTake(b === NOW ? null : idB);
  const before = a === NOW ? scene : left.data?.snapshot,
    after = b === NOW ? scene : right.data?.snapshot;
  const diff = useQuery<{ differences: TakeDifference[] }>({
    queryKey: [`/api/takes/${idA}/diff/${idB}`],
    enabled: !live,
  });
  // The server only knows takes; the same function answers here for the scene
  // on screen, and when that request fails.
  const local = live || !!diff.error;
  const differences = useMemo(
    () => (local ? before && after && diffScenes(before, after) : diff.data?.differences),
    [local, before, after, diff.data],
  );
  const size = before && after && sizeChange(before, after), count = (differences?.length ?? 0) + (size ? 1 : 0);
  const said = useMemo(() => (before && after && differences ? verdict(before, after, differences) : ""), [before, after, differences]);
  // Components and sightlines read two frozen takes.
  const components = useComponentDelta(live ? undefined : before, live ? undefined : after, idA, idB);
  const sideA = useMemo(() => (a !== NOW && left.data?.snapshot ? { id: a.id, number: a.number, snapshot: left.data.snapshot } : null), [left.data, idA]),
    sideB = useMemo(() => (b !== NOW && right.data?.snapshot ? { id: b.id, number: b.number, snapshot: right.data.snapshot } : null), [right.data, idB]);
  const camera = takesSettings(scene).camera;
  const box = useRef<HTMLDivElement>(null);
  const extras = useMemo(() => tintExtras(differences ?? []), [differences]);
  const pickers =
    takes && onPair ? (
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <SidePicker side="A" value={idA} other={idB} takes={takes} onChange={(id) => onPair(id, idB)} />
        <span aria-hidden>→</span>
        <SidePicker side="B" value={idB} other={idA} takes={takes} onChange={(id) => onPair(idA, id)} />
        {onClose && <Button size="sm" variant="ghost" className="ml-auto min-h-11 sm:min-h-8" onClick={onClose}>Close compare</Button>}
      </div>
    ) : null;
  const unread = [left, right].filter((side) => side.error && !side.data);
  if (!before || !after)
    return (
      <section aria-label="Compare takes" data-compare tabIndex={-1} className="space-y-2">
        {pickers}
        {unread.length ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-xs">
            <p>The takes could not be read: {serverReason(unread[0].error!)}</p>
            <Button size="sm" variant="outline" className="min-h-11 sm:min-h-9" disabled={unread.some((side) => side.isFetching)} onClick={() => unread.forEach((side) => void side.refetch())}>Retry</Button>
          </div>
        ) : (
          <p role="status">Loading takes…</p>
        )}
      </section>
    );
  const drag = (e: React.PointerEvent) => {
    const rect = box.current!.getBoundingClientRect();
    setSplit(Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100)));
  };
  return (
    <section aria-label="Compare takes" data-compare tabIndex={-1} className="space-y-2 focus-visible:outline focus-visible:outline-1 focus-visible:outline-ring">
      {pickers}
      <div className="flex flex-wrap items-center gap-1 text-xs">
        <span className="mr-2">
          {sideName(a)} ↔ {sideName(b)}
        </span>
        {(["plan", "wipe", "overlay"] as const).map((m) => (
          <Button key={m} size="sm" variant={mode === m ? "secondary" : "ghost"} aria-pressed={mode === m} onClick={() => setMode(m)} className="min-h-11 capitalize sm:min-h-8">
            {m}
          </Button>
        ))}
      </div>
      <p role="status" className="text-sm">{said}</p>
      {live && unsaved && <p className="text-xs text-muted-foreground">The scene here is the one on screen: {unsaved}.</p>}
      {mode === "plan" && differences && (
        <PlanCompare a={before} b={after} from={sideName(a)} to={sideName(b)} differences={differences} />
      )}
      <div ref={box} hidden={mode === "plan"} className="relative h-72 border select-none">
        {mode === "wipe" ? (
          <>
            <div className="absolute inset-0">
              <Viewport scene={before} assetUrl={assetUrl} readOnly cameraPose={camera} noticeSide="left" />
            </div>
            <div className="absolute inset-0" style={{ clipPath: `inset(0 0 0 ${split}%)` }}>
              <Viewport scene={after} assetUrl={assetUrl} readOnly cameraPose={camera} noticeSide="right" />
            </div>
            <div
              role="slider"
              aria-label="Wipe position"
              aria-valuenow={Math.round(split)}
              aria-valuemin={0}
              aria-valuemax={100}
              tabIndex={0}
              className="absolute top-0 bottom-0 w-1 bg-primary cursor-ew-resize"
              style={{ left: `${split}%` }}
              onPointerDown={(e) => (e.target as HTMLElement).setPointerCapture(e.pointerId)}
              onPointerMove={(e) => e.buttons === 1 && drag(e)}
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft") setSplit((v) => Math.max(0, v - 5));
                if (e.key === "ArrowRight") setSplit((v) => Math.min(100, v + 5));
                if (e.key === "Home") setSplit(0);
                if (e.key === "End") setSplit(100);
              }}
            />
          </>
        ) : mode === "overlay" && (
          <Viewport scene={after} assetUrl={assetUrl} readOnly cameraPose={camera} extras={extras} />
        )}
      </div>
      {mode === "overlay" && (
        <ul aria-label="Overlay colours" className="flex flex-wrap gap-3 text-[11px]">
          {(Object.keys(differenceColours) as TakeDifference["kind"][]).map((kind) => (
            <li key={kind} className="inline-flex items-center gap-1">
              <span
                aria-hidden
                data-kind={kind}
                className="inline-block h-2.5 w-2.5 rounded-sm"
                style={{ background: hex(differenceColours[kind]) }}
              />
              {kind}
            </li>
          ))}
        </ul>
      )}
      {differences && (
        <p className="text-xs text-muted-foreground">
          {count} {count === 1 ? "difference" : "differences"} from {sideName(a)} to {sideName(b)}
        </p>
      )}
      <table className="w-full text-xs font-mono" aria-label="Differences">
        <tbody>
          {size && (
            <tr>
              <td className="py-1 pr-2">Resized</td>
              <td className="pr-2">The scene</td>
              <td className="pr-2" colSpan={2}>{size.join(" → ")}</td>
            </tr>
          )}
          {differences && count === 0 && (
            <tr>
              <td className="text-muted-foreground">
                {components && components.counts.preserved < components.lines.length
                  ? "Nothing here moved or changed size by 5 cm or more, or was swapped, added or removed. What changed on the pieces is under Components."
                  : "Nothing to list."}
              </td>
            </tr>
          )}
          {differences?.map((d, i) => (
            <tr key={i} className="border-t">
              <td className="py-1 pr-2 capitalize">{d.kind}</td>
              <td className="pr-2 [overflow-wrap:anywhere]">{d.name}</td>
              <td className="pr-2">{differenceValue(d)}</td>
              <td className="text-right">
                <ProvenanceTag value={d.provenance} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-xs text-muted-foreground">
        Moves and size changes under 5 cm are not listed, nor are changes to finishes, details and settings.
        {live && " Components and sightlines can be compared between two takes only."}
      </p>
      {sideA && sideB && (
        <>
          <ComponentChanges a={sideA} b={sideB} delta={components} scene={scene} onShow={onShowObject} />
          <SightlineReviewPanel a={left.data!} b={right.data!} />
        </>
      )}
    </section>
  );
}

type ActionKind = "save" | "restore" | "branch" | "approve" | "rename";
interface TakeRequest {
  kind: ActionKind;
  method: string;
  path: string;
  body?: unknown;
  /** The take the action is on; none for Save. */
  take: Pick<Take, "id" | "number"> | null;
  /** Keep the working scene as a take of this scene before the restore or branch. */
  saveFirst?: boolean;
  /** The take that was current before a restore or branch, or the one saved first, for Go back. */
  from?: string;
}
/** The actions that replace the working scene. */
type Switch = "restore" | "branch";
const pendingVerb: Record<ActionKind, string> = {
  save: "Saving a take",
  restore: "Restoring",
  branch: "Branching from",
  approve: "Approving",
  rename: "Renaming",
};
const noun: Record<ActionKind, string> = {
  save: "Save",
  restore: "Restore",
  branch: "Branch",
  approve: "Approve",
  rename: "Rename",
};

/** The server's reason from an apiRequest error, never raw transport text. */
export const serverReason = (e: Error) => reasonText(e.message);

export function TakesPanel({
  scene,
  open,
  onOpenChange,
  onExport,
  initialTakeId,
  onShowObject,
}: {
  scene: Scene;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Opens the Export sheet on a take, once this panel has closed and returned focus. */
  onExport?: (takeId: string) => void;
  initialTakeId?: string | null;
  /** Selects a piece in the working scene; the panel has closed by then. */
  onShowObject?: (objectId: string) => void;
}) {
  const client = useQueryClient();
  const key = [`/api/scenes/${scene.id}/takes`];
  const list = useQuery<TakeList>({ queryKey: key, enabled: open, staleTime: 0 });
  const [view, setView] = useState<"tree" | "sheet" | "history">("tree"),
    [focus, setFocus] = useState<string | null>(initialTakeId ?? null),
    [picked, setPicked] = useState<string[]>([]),
    [comparing, setComparing] = useState<[string, string] | null>(null),
    [renaming, setRenaming] = useState<string | null>(null),
    [renameValue, setRenameValue] = useState(""),
    [renameError, setRenameError] = useState(""),
    [failure, setFailure] = useState<{ request: TakeRequest; reason: string } | null>(null),
    [link, setLink] = useState<{ take: Take; url: string; copied: boolean } | null>(null),
    [rendering, setRendering] = useState<string | null>(null),
    [publishing, setPublishing] = useState<string | null>(null),
    [reviewing, setReviewing] = useState<string | null>(null),
    [separating, setSeparating] = useState<string | null>(null),
    // By take, so a typed name is still there after a look at another view.
    [separateNames, setSeparateNames] = useState<Record<string, string | undefined>>({}),
    [confirming, setConfirming] = useState<{ kind: Switch; take: Take; revision: number; from?: string; changes: string; since?: number } | null>(null),
    [moved, setMoved] = useState<{ now: string; back: string; branchedFrom?: number } | null>(null);
  useEffect(() => {
    if (open && initialTakeId) setFocus(initialTakeId);
  }, [initialTakeId, open]);
  const refresh = () =>
    client.invalidateQueries({
      predicate: (q) =>
        typeof q.queryKey[0] === "string" &&
        (q.queryKey[0] === key[0] || (q.queryKey[0] === "/api/scenes" && q.queryKey[1] === scene.id)),
    });
  const action = useMutation({
    mutationFn: async ({ kind, method, path, body, saveFirst }: TakeRequest): Promise<{ data: unknown; saved?: Take }> => {
      if (!saveFirst) return { data: await (await apiRequest(method, path, body ?? {})).json() };
      const saved = (await (await apiRequest("POST", `/api/scenes/${scene.id}/takes`, {})).json()) as Take;
      try {
        // Saving marks the new take Current, which is one revision. Any other
        // change since then is not in that take, so the request is refused.
        return { data: await (await apiRequest(method, path, { baseRevision: saved.sceneRevision + 1 })).json(), saved };
      } catch (e) {
        // A branch can fail after its restore landed, so only a restore says what is Current.
        const reason = `${serverReason(e as Error)}. The working scene was saved as Take ${saved.number}${kind === "restore" ? ", which is now Current" : ""}`;
        throw Object.assign(new Error(reason), { savedId: saved.id });
      }
    },
    onSuccess: ({ data, saved }, request) => {
      setFailure(null);
      if (request.kind === "rename") {
        setRenaming(null);
        setRenameError("");
      }
      if (request.kind === "restore" || request.kind === "branch") {
        const branch = request.kind === "branch";
        const now = branch ? (data as Take).id : request.take!.id, back = saved?.id ?? request.from;
        setMoved(back && back !== now ? { now, back, ...(branch ? { branchedFrom: request.take!.number } : {}) } : null);
      }
      // Still pending until the scene and list are read again: the next restore
      // or branch is checked against the revision shown.
      return refresh();
    },
    onError: (e: Error & { savedId?: string }, request) => {
      const reason = serverReason(e);
      if (request.kind === "rename")
        setRenameError(`Rename failed: ${reason}. Your typed name is kept; Save to retry or Cancel.`);
      else setFailure({ request: { ...request, from: e.savedId ?? request.from }, reason });
      // A branch can fail after its restore landed: reload so the markers shown are the server's.
      void refresh();
    },
  });
  const pending = action.isPending;
  // The live scene holds the Current and Approved pointers. The list can be
  // older: a take saved in another tab or by the command rail is not in it yet.
  const pointers = takesSettings(scene);
  const listed = list.data?.takes;
  const takes = useMemo(
    () =>
      (listed ?? []).map((t) =>
        pointers.currentTakeId ? { ...t, current: t.id === pointers.currentTakeId, approved: t.id === pointers.approvedTakeId } : t),
    [listed, pointers.currentTakeId, pointers.approvedTakeId],
  );
  const unlisted = !!listed && !!pointers.currentTakeId && !listed.some((t) => t.id === pointers.currentTakeId);
  useEffect(() => {
    if (open && unlisted) void client.invalidateQueries({ queryKey: key });
  }, [open, unlisted, pointers.currentTakeId]);
  const tree = takeTree(takes);
  const focused = takes.find((t) => t.id === focus) ?? takes.find((t) => t.current);
  const send = (request: TakeRequest) => {
    if (action.isPending) return;
    setFailure(null);
    action.mutate(request);
  };
  const save = () => send({ kind: "save", method: "POST", path: `/api/scenes/${scene.id}/takes`, take: null });
  const takeAction = (kind: Switch | "approve", take: Take) => {
    if (kind === "approve") return send({ kind, method: "POST", path: `/api/takes/${take.id}/approve`, take });
    if (action.isPending || why(kind, take)) return;
    // A branch that failed after its restore landed left its own take Current:
    // the way back is still the take before it.
    const half = failure?.request.kind === "branch" && failure.request.take?.id === take.id && current?.id === take.id;
    const from = half ? failure.request.from : current?.id;
    if (working === "same") return switchTo(kind, take, scene.revision, from);
    // The scene holds work the current take does not, or that cannot be known.
    setFailure(null);
    setConfirming({ kind, take, revision: scene.revision, from, changes, since: saved.data?.number });
  };
  const switchTo = (kind: Switch, take: Take, baseRevision: number, from?: string, saveFirst = false) =>
    send({ kind, method: "POST", path: `/api/takes/${take.id}/${kind}`, body: { baseRevision }, take, saveFirst, from });
  // Current names the take last saved or restored; the working scene can have
  // moved on since (#846). The snapshot never changes, so it is read once.
  const current = takes.find((t) => t.current);
  // The pointer, not the list: a take saved elsewhere may not be listed yet.
  const currentId = pointers.currentTakeId ?? current?.id;
  const saved = useQuery<Take>({ queryKey: [`/api/takes/${currentId}`], enabled: open && !!currentId });
  const snapshot = saved.data?.snapshot;
  const working = useMemo(() => {
    if (!snapshot) return currentId && saved.isPending ? "comparing" : "unknown";
    return workingSceneDiffers(snapshot, scene) ? "changed" : "same";
  }, [snapshot, currentId, saved.isPending, scene]);
  const changes = useMemo(() => {
    if (!snapshot || working !== "changed") return "";
    const listed = diffScenes(snapshot, scene);
    return listed.length ? summarise(listed) : "details or settings changed";
  }, [snapshot, working, scene]);
  // Edits on screen that the server does not have are in no take, and a take
  // saved now would leave them out.
  const outbox = sceneOutboxes(client).for(scene.id);
  const edits = useSyncExternalStore(outbox.subscribe, outbox.snapshot);
  const unsaved = edits.conflict
    ? "your last changes met a newer version of the scene; close Takes to choose what to keep"
    : edits.held
      ? "your last changes are not saved yet"
      : edits.count
        ? "your last changes are still being saved"
        : "";
  const waiting = unsaved || (working === "comparing" ? "comparing the working scene with the current take" : "");
  const panel = useRef<HTMLDivElement>(null);
  const confirmed = useRef<string | null>(null);
  const openedCompare = useRef<string | null>(null);
  const confirmSwitch = (saveFirst: boolean) => {
    if (!confirming) return;
    confirmed.current = confirming.take.id;
    setConfirming(null);
    switchTo(confirming.kind, confirming.take, confirming.revision, confirming.from, saveFirst);
  };
  const retry = (request: TakeRequest) => {
    const { kind } = request, take = takes.find((t) => t.id === request.take?.id);
    // The scene may have changed since the refusal: show what would be lost now.
    if (take && (kind === "restore" || kind === "branch")) takeAction(kind, take);
    else send(request);
  };
  /** Against the current take; the current take itself against the scene as it is now. */
  const compareFrom = (take: Take) => {
    openedCompare.current = take.id;
    setComparing([take.id, current && current.id !== take.id ? current.id : NOW]);
    // Already open, or drawn once this has rendered.
    setTimeout(() => panel.current?.querySelector<HTMLElement>("[data-compare]")?.focus());
  };
  const closeCompare = () => {
    setComparing(null);
    focusFirstOf([panel.current?.querySelector<HTMLElement>(`[data-compare-take="${openedCompare.current}"]`), panel.current]);
  };
  const historyButton = useRef<HTMLButtonElement>(null);
  const showHistory = () => {
    setView("history");
    // The row that held focus is gone: after the palette has tried to give it back, keep focus in the panel.
    setTimeout(() => historyButton.current?.focus());
  };
  const startRename = (take: Take) => {
    setRenaming(take.id);
    setRenameValue(take.name);
    setRenameError("");
  };
  const saveRename = (take: Take) => {
    const name = renameValue.trim();
    if (!name) return setRenameError("A take needs a name.");
    send({ kind: "rename", method: "PATCH", path: `/api/takes/${take.id}`, body: { name }, take });
  };
  const exporting = useRef<string | null>(null);
  const exportTake = (take: Take) => {
    exporting.current = take.id;
    onOpenChange(false);
  };
  const copyLink = async (take: Take) => {
    const url = takeLink(scene.id, take.id);
    try {
      if (!navigator.clipboard?.writeText) throw new Error("No clipboard");
      await navigator.clipboard.writeText(url);
      setLink({ take, url, copied: true });
    } catch {
      setLink({ take, url, copied: false });
    }
  };
  const why = (kind: ActionKind, take: Take) => {
    if (kind === "approve") return take.approved ? "Already approved" : "";
    if (kind === "restore" && take.current && !unsaved) {
      if (working === "same") return "Already the current take, and the working scene matches it";
      if (working === "comparing") return "Comparing the working scene with this take";
    }
    return kind === "restore" || kind === "branch" ? waiting : "";
  };
  const moveFocus = (step: number) => {
    if (!tree.length) return;
    const at = tree.findIndex((r) => r.take.id === focused?.id);
    const next = tree[Math.max(0, Math.min(tree.length - 1, (at < 0 ? 0 : at) + step))].take;
    setFocus(next.id);
    document.querySelector<HTMLElement>(`[data-take-row="${next.id}"]`)?.focus();
  };
  // Palette entries and keys for the panel's actions, on the focused take.
  // Keys are registered only while the panel is open, and the focused-take
  // actions only in the tree, where the focused take and its rename field are
  // shown. ⇧R (restore in the design) is Blockout's ramp tool, so restore stays
  // palette-only.
  useEffect(() => {
    if (!open || !focused) return;
    const idle = () => !pending && !confirming;
    const off = [
      registerShortcut({ id: "takes-save", label: "Takes: save a take", key: "shift+t", run: save, enabled: idle }),
      registerShortcut({ id: "takes-history", label: "Takes: history of changes", key: "", run: showHistory }),
    ];
    if (view === "tree")
      off.push(
        registerShortcut({
          id: "takes-restore",
          label: `Takes: restore Take ${focused.number}`,
          key: "",
          run: () => takeAction("restore", focused),
          enabled: () => idle() && !why("restore", focused),
        }),
        registerShortcut({ id: "takes-branch", label: `Takes: branch from Take ${focused.number}`, key: "b", run: () => takeAction("branch", focused), enabled: () => idle() && !why("branch", focused) }),
        registerShortcut({
          id: "takes-approve",
          label: `Takes: approve Take ${focused.number}`,
          key: "a",
          run: () => takeAction("approve", focused),
          enabled: () => idle() && !why("approve", focused),
        }),
        ...(onExport ? [registerShortcut({ id: "takes-export", label: `Takes: export Take ${focused.number}`, key: "", run: () => exportTake(focused), enabled: idle })] : []),
        registerShortcut({ id: "takes-rename", label: `Takes: rename Take ${focused.number}`, key: "f2", run: () => startRename(focused), enabled: idle }),
        registerShortcut({ id: "takes-link", label: `Takes: copy link to Take ${focused.number}`, key: "l", run: () => void copyLink(focused) }),
        registerShortcut({ id: "takes-compare", label: `Takes: compare Take ${focused.number}`, key: "", run: () => compareFrom(focused), enabled: idle }),
        registerShortcut({ id: "takes-separate-design", label: `Takes: start a separate design from Take ${focused.number}`, key: "", run: () => setSeparating(focused.id), enabled: idle }),
        registerShortcut({ id: "takes-review-return", label: `Takes: review a return for Take ${focused.number}`, key: "", run: () => setReviewing(focused.id), enabled: idle }),
        registerShortcut({ id: "takes-previous", label: "Takes: previous take", key: "arrowup", run: () => moveFocus(-1) }),
        registerShortcut({ id: "takes-next", label: "Takes: next take", key: "arrowdown", run: () => moveFocus(1) }),
      );
    return () => off.forEach((fn) => fn());
  }, [open, focused?.id, focused?.number, focused?.current, focused?.approved, scene.id, scene.revision, working, changes, waiting, confirming, pending, view, tree.length]);
  // One attempt per take while the panel is open. The list still shows a take
  // without its thumbnail until the refetch lands, and after a failed upload.
  const attempted = useRef(new Set<string>());
  useEffect(() => {
    if (!open) attempted.current.clear();
  }, [open]);
  const missing = takes.find((t) => !t.thumbnailKey && t.id !== rendering && !attempted.current.has(t.id));
  useEffect(() => {
    if (open && !rendering && missing) setRendering(missing.id);
  }, [open, rendering, missing?.id]);
  const renderingTake = takes.find((t) => t.id === rendering);
  const byId = (id: string) => takes.find((t) => t.id === id);
  const side = (id: string): Side | undefined => (id === NOW ? NOW : byId(id));
  const pair = comparing && side(comparing[0]) && side(comparing[1]) ? [side(comparing[0])!, side(comparing[1])!] : null;
  const comparison = pair && (
    <Compare
      a={pair[0]}
      b={pair[1]}
      scene={scene}
      takes={takes}
      start={view === "tree" ? "plan" : "wipe"}
      unsaved={unsaved}
      onShowObject={onShowObject}
      onClose={closeCompare}
      onPair={(a, b) => {
        setComparing([a, b]);
        setPicked([a, b].filter((id) => id !== NOW));
      }}
    />
  );
  const compareWhy =
    picked.length === 2
      ? ""
      : takes.length === 1
        ? "Compare needs two takes; this scene has one."
        : `Select exactly two takes to compare (${picked.length} selected).`;
  const pendingRequest = pending ? action.variables : undefined;
  const failedTake = failure && takes.find((t) => t.id === failure.request.take?.id);
  // Only while it is true: the scene is that take, unchanged.
  const movedTo = moved && moved.now === currentId && working === "same" ? takes.find((t) => t.id === moved.now) : undefined;
  const goBack = movedTo && takes.find((t) => t.id === moved!.back);
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        ref={panel}
        side="right"
        className="w-full sm:w-[720px] sm:max-w-[720px] overflow-auto font-mono"
        // Escape in the rename field cancels the rename; it must not also close the panel.
        onEscapeKeyDown={(e) => {
          if ((e.target as Partial<HTMLElement> | null)?.closest?.("[data-rename-field]")) e.preventDefault();
        }}
      >
        <AfterClose
          run={() => {
            const id = exporting.current;
            exporting.current = null;
            if (id) onExport?.(id);
          }}
        />
        <SheetHeader>
          <SheetTitle>Takes</SheetTitle>
        </SheetHeader>
        {renderingTake && (
          <ThumbnailRenderer
            key={renderingTake.id}
            take={renderingTake}
            scene={scene}
            onDone={() => {
              attempted.current.add(renderingTake.id);
              // An upload that outlived its panel must not end the render running now.
              setRendering((id) => (id === renderingTake.id ? null : id));
              void client.invalidateQueries({ queryKey: key });
            }}
          />
        )}
        <div className="flex flex-wrap gap-1 my-3">
          <Button size="sm" variant={view === "tree" ? "secondary" : "ghost"} aria-pressed={view === "tree"} onClick={() => setView("tree")}>
            Tree
          </Button>
          <Button size="sm" variant={view === "sheet" ? "secondary" : "ghost"} aria-pressed={view === "sheet"} onClick={() => setView("sheet")}>
            Contact sheet
          </Button>
          <Button ref={historyButton} size="sm" variant={view === "history" ? "secondary" : "ghost"} aria-pressed={view === "history"} onClick={() => setView("history")}>
            History
          </Button>
          <Button size="sm" className="ml-auto" disabled={pending} onClick={save}>
            Save take <kbd className="ml-2">⇧T</kbd>
          </Button>
        </div>
        {failure && (
          <div role="alert" className="text-xs text-destructive mb-2 border border-destructive/40 p-2 space-y-1">
            <p>
              {noun[failure.request.kind]} failed
              {failure.request.take ? ` for Take ${failure.request.take.number}` : ""}: {failure.reason}.
              {failure.request.kind === "branch" || failure.request.saveFirst
                ? " The list has been reloaded from the server."
                : " Names, markers and your selection are unchanged."}
            </p>
            <div className="flex gap-1">
              <Button size="sm" variant="outline" disabled={pending || (!!failedTake && !!why(failure.request.kind, failedTake))} onClick={() => retry(failure.request)}>
                Retry
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setFailure(null)}>
                Dismiss
              </Button>
            </div>
          </div>
        )}
        {pendingRequest && (
          <p role="status" className="text-xs">
            {pendingVerb[pendingRequest.kind]}
            {pendingRequest.take ? ` Take ${pendingRequest.take.number}` : ""}…
          </p>
        )}
        {movedTo && goBack && !pending && (
          <div role="status" className="mb-2 flex flex-wrap items-center gap-2 text-xs">
            <span>
              The scene is now Take {movedTo.number}{moved!.branchedFrom ? `, branched from Take ${moved!.branchedFrom}` : ""}.
            </span>
            <Button size="sm" variant="outline" className="min-h-11 sm:min-h-9" disabled={!!why("restore", goBack)} onClick={() => takeAction("restore", goBack)}>
              Go back to Take {goBack.number}
            </Button>
          </div>
        )}
        {link &&
          (link.copied ? (
            <p role="status" className="text-xs text-muted-foreground mb-2">
              Link to Take {link.take.number} copied.
            </p>
          ) : (
            <div className="text-xs mb-2 space-y-1">
              <p role="alert">Clipboard denied. Select the link and copy it yourself:</p>
              <Input
                readOnly
                aria-label={`Link to Take ${link.take.number}`}
                value={link.url}
                onFocus={(e) => e.currentTarget.select()}
                className="h-7 text-xs"
              />
            </div>
          ))}
        {/* A list that could not be read again stays, with what is being typed in it. */}
        {list.error && list.data && <p role="alert" className="mb-2 text-xs">The takes could not be read again, so this list may be out of date: {serverReason(list.error)}</p>}
        {list.isLoading ? (
          <p role="status">Loading takes…</p>
        ) : list.error && !list.data ? (
          <p role="alert">{serverReason(list.error)}</p>
        ) : view === "history" ? (
          <SceneHistoryList scene={scene} takes={takes} />
        ) : view === "tree" ? (
          <>
            {comparison && <div className="mb-4 border-b pb-4">{comparison}</div>}
            {takes.length === 1 && (
              <div className="border border-dashed p-4 text-xs mb-3 space-y-1">
                <p>This scene has one take.</p>
                <p className="text-muted-foreground">
                  Save a take before trying an option; restore or branch from any take later. Assets are stored
                  once, so a take costs almost nothing. Compare… shows what has changed since.
                </p>
              </div>
            )}
            <p className="text-[11px] text-muted-foreground mb-2">
              Restore puts a saved snapshot back as the working scene and marks it Current; Branch does the same and
              saves a new take from it. No take is deleted. If the working scene has changed since the current take, both ask
              first. This is not a general editor undo. ↑ ↓ move between takes.
            </p>
            {waiting && (
              <p id="takes-waiting" className="mb-2 text-xs text-muted-foreground">Restore and Branch are off · {waiting}.</p>
            )}
            <ol className="space-y-2" aria-label="Take tree">
              {tree.map(({ take, column, branchFrom }) => {
                const restoreOff = why("restore", take),
                  // What holds for every take is said once, above the tree.
                  restoreWhy = restoreOff === waiting ? "" : restoreOff,
                  approveWhy = why("approve", take);
                return (
                  <li
                    key={take.id}
                    style={{ marginLeft: column * 24 }}
                    className={`border p-2 flex flex-wrap gap-3 ${focused?.id === take.id ? "border-primary" : ""}`}
                    onClick={() => setFocus(take.id)}
                  >
                    {take.thumbnailUrl ? (
                      <img alt="" src={take.thumbnailUrl} className="w-24 aspect-[8/5] object-cover" />
                    ) : (
                      <div className="w-24 aspect-[8/5] bg-muted" />
                    )}
                    <div className="flex-1 min-w-0 text-xs space-y-1">
                      {branchFrom && (
                        <p className="text-muted-foreground">↳ branch from Take {branchFrom.number}</p>
                      )}
                      <div className="flex flex-wrap items-center gap-2">
                        {renaming === take.id ? (
                          <span className="flex flex-wrap items-center gap-1">
                            <Input
                              autoFocus
                              data-rename-field
                              aria-label="Take name"
                              value={renameValue}
                              aria-invalid={!!renameError}
                              aria-describedby={renameError ? `rename-error-${take.id}` : undefined}
                              onChange={(e) => {
                                setRenameValue(e.target.value);
                                setRenameError("");
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  saveRename(take);
                                }
                                if (e.key === "Escape") {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  setRenaming(null);
                                }
                              }}
                              className="h-7 w-48 text-xs"
                            />
                            <Button size="sm" variant="outline" disabled={pending} onClick={() => saveRename(take)}>
                              Save
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => setRenaming(null)}>
                              Cancel
                            </Button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            data-take-row={take.id}
                            aria-current={focused?.id === take.id ? "true" : undefined}
                            onClick={() => setFocus(take.id)}
                            className="font-bold text-left focus-visible:outline focus-visible:outline-1 focus-visible:outline-primary"
                          >
                            Take {take.number} · {take.name}
                          </button>
                        )}
                        {take.current && <StatusLabel className="border-primary text-primary">Current</StatusLabel>}
                        {take.approved && <StatusLabel>Approved</StatusLabel>}
                        {take.current && working === "changed" && <StatusLabel>Working scene changed</StatusLabel>}
                      </div>
                      {take.current && working === "changed" && (
                        <p data-testid="working-scene-changes">Not in this take: {changes}.</p>
                      )}
                      {take.current && working === "unknown" && (
                        <p data-testid="working-scene-changes">The working scene could not be compared with this take.</p>
                      )}
                      {renaming === take.id && renameError && (
                        <p id={`rename-error-${take.id}`} role="alert" className="text-destructive">
                          {renameError}
                        </p>
                      )}
                      <p className="text-muted-foreground">
                        {take.author} · {new Date(take.createdAt).toLocaleString()}
                      </p>
                      <p>{take.summary}</p>
                      <div className="flex flex-wrap items-center gap-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={pending || !!restoreOff}
                          aria-describedby={restoreWhy ? `restore-why-${take.id}` : restoreOff ? "takes-waiting" : undefined}
                          onClick={() => takeAction("restore", take)}
                        >
                          Restore
                        </Button>
                        <Button size="sm" variant="ghost" disabled={pending || !!waiting} aria-describedby={waiting ? "takes-waiting" : undefined} onClick={() => takeAction("branch", take)}>
                          Branch from here <kbd className="ml-1 text-muted-foreground">B</kbd>
                        </Button>
                        <Button size="sm" variant="ghost" disabled={pending} onClick={() => startRename(take)}>
                          Rename <kbd className="ml-1 text-muted-foreground">F2</kbd>
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={pending || !!approveWhy}
                          aria-describedby={approveWhy ? `approve-why-${take.id}` : undefined}
                          onClick={() => takeAction("approve", take)}
                        >
                          Approve <kbd className="ml-1 text-muted-foreground">A</kbd>
                        </Button>
                        <Button size="sm" variant="ghost" className="min-h-11 sm:min-h-9" disabled={pending} data-compare-take={take.id} onClick={() => compareFrom(take)}>
                          Compare…
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="min-h-11 sm:min-h-9"
                          disabled={pending}
                          aria-expanded={separating === take.id}
                          onClick={() => setSeparating(separating === take.id ? null : take.id)}
                        >
                          Separate design…
                        </Button>
                        {onExport && (
                          <Button size="sm" variant="ghost" className="min-h-11 sm:min-h-9" disabled={pending} onClick={() => exportTake(take)}>
                            Export…
                          </Button>
                        )}
                        <Button size="sm" variant="ghost" onClick={() => void copyLink(take)}>
                          Copy link <kbd className="ml-1 text-muted-foreground">L</kbd>
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={pending}
                          aria-expanded={publishing === take.id}
                          onClick={() => setPublishing(publishing === take.id ? null : take.id)}
                        >
                          Publish…
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={pending}
                          aria-expanded={reviewing === take.id}
                          onClick={() => setReviewing(reviewing === take.id ? null : take.id)}
                        >
                          Review return…
                        </Button>
                      </div>
                      {open && focused?.id === take.id && <NativeTakeTools key={take.id} takeId={take.id} />}
                      {(restoreWhy || approveWhy) && (
                        <p className="text-muted-foreground">
                          {restoreWhy && <span id={`restore-why-${take.id}`}>Restore is off · {restoreWhy}. </span>}
                          {approveWhy && <span id={`approve-why-${take.id}`}>Approve is off · {approveWhy}.</span>}
                        </p>
                      )}
                      {publishing === take.id && <PublishTake take={take} onClose={() => setPublishing(null)} />}
                    </div>
                    {separating === take.id && (
                      <div className="basis-full min-w-0">
                        <SeparateDesign
                          take={take}
                          scene={scene}
                          name={separateNames[take.id]}
                          onName={(name) => setSeparateNames((names) => ({ ...names, [take.id]: name }))}
                          onClose={() => {
                            setSeparating(null);
                            focusFirstOf([panel.current?.querySelector<HTMLElement>(`[data-take-row="${take.id}"]`), panel.current]);
                          }}
                          onOpenScene={() => onOpenChange(false)}
                        />
                      </div>
                    )}
                    {reviewing === take.id && (
                      <div className="basis-full min-w-0">
                        <ReviewReturn take={take} scene={scene} onClose={() => setReviewing(null)} />
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>
            {open && focused && <StillRequest key={focused.id} take={focused} />}
          </>
        ) : (
          <div className="space-y-4">
            <p className="text-xs text-muted-foreground">
              Every tile is rendered from the same camera at {THUMB.width} × {THUMB.height}. Select two to compare.
            </p>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2" aria-label="Contact sheet">
              {takes.map((take) => (
                <Tile
                  key={take.id}
                  take={take}
                  selected={picked.includes(take.id)}
                  onToggle={() =>
                    setPicked((ids) => (ids.includes(take.id) ? ids.filter((x) => x !== take.id) : [...ids, take.id]))
                  }
                />
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span>{picked.length} selected</span>
              <Button
                size="sm"
                variant="ghost"
                disabled={!picked.length}
                onClick={() => {
                  setPicked([]);
                  setComparing(null);
                }}
              >
                Clear
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={!!compareWhy}
                aria-describedby={compareWhy ? "compare-why" : undefined}
                onClick={() => setComparing([picked[0], picked[1]])}
              >
                Compare selected
              </Button>
              {compareWhy && (
                <span id="compare-why" className="text-muted-foreground">
                  {compareWhy}
                </span>
              )}
            </div>
            {comparison}
          </div>
        )}
      </SheetContent>
      <AlertDialog open={!!confirming} onOpenChange={(next) => !next && setConfirming(null)}>
        <AlertDialogContent
          // The button that asked is off while the request runs, so focus would
          // land behind the panel. The contact sheet has no row: the panel then.
          onCloseAutoFocus={() => {
            const id = confirmed.current;
            confirmed.current = null;
            if (id) focusFirstOf([panel.current?.querySelector<HTMLElement>(`[data-take-row="${id}"]`), panel.current]);
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirming?.kind === "branch" ? "Branch from" : "Restore"} Take {confirming?.take.number} over the working scene?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirming?.changes
                ? `The working scene has changed since Take ${confirming.since}: ${confirming.changes}. `
                : "The working scene could not be compared with its current take, so it may hold changes that are in no take. "}
              The scene becomes Take {confirming?.take.number}, and changes that are in no take are lost. Save them as a
              take first to keep them. Every take is kept.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-2">
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button variant="outline" onClick={() => confirmSwitch(false)}>{confirming?.kind === "branch" ? "Branch" : "Restore"} without saving</Button>
            <Button onClick={() => confirmSwitch(true)}>Save a take, then {confirming?.kind ?? "restore"}</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Sheet>
  );
}

export { describeDifference };
