// Helpers shared by the four lens panels (#15–#18).
import { createContext, useContext, useEffect, type ReactNode } from "react";
import type { Scene, SceneObject, SceneObjectInput, SceneOp } from "@shared/scene";
import type { Vec2 } from "@shared/lens/geometry";
import { footprint } from "@shared/lens/geometry";
import { LengthInput } from '@/components/ui/length-input';
import { uploadFailure } from "@/lib/upload-failure";
import { postAsset } from "@/lib/post-asset";
import { useDisplayUnits } from '@/lib/units';

/** The current selection in lens drawings: the primary token, as in the outliner (docs/design-system.md). */
export const SELECTION_COLOUR = "hsl(var(--primary))";
/** Inline style so the token's CSS variable resolves on SVG elements. */
export const selectedStroke = { stroke: SELECTION_COLOUR } as const;
import { viewportBridge, type SunLight, type ViewOverride } from "@/components/studio/viewport-bridge";

export function newId(prefix: string) {
  return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
}
/** An add op for a lens object with the scene's usual defaults filled in. */
export function addObject(
  input: Pick<SceneObjectInput, "kind" | "name" | "params" | "position" | "size"> &
    Partial<SceneObjectInput>,
): SceneOp {
  return {
    type: "add",
    object: {
      id: newId(input.kind.replace(/_/g, "-")),
      parentId: null,
      group: "set",
      role: input.kind.replace(/_/g, " "),
      rotation: { x: 0, y: 0, z: 0 },
      status: "blockout",
      asset: null,
      material: null,
      notes: null,
      visible: true,
      locked: false,
      ...input,
    },
  };
}
export function setSetting(key: string, value: unknown): SceneOp {
  return { type: "set scene setting", key, value };
}
export async function uploadBlob(blob: Blob, type: string, signal?:AbortSignal): Promise<string> {
  const res = await postAsset(blob, type, signal);
  if (!res.ok) throw await uploadFailure(res);
  return (await res.json()).key as string;
}
export function dataUrlToBlob(url: string) {
  const [head, body] = url.split(",");
  const type = /data:([^;]+)/.exec(head)?.[1] ?? "image/png";
  const bin = atob(body);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return new Blob([out], { type });
}
export function download(data: Uint8Array | string, name: string, type: string) {
  const blob = new Blob([typeof data === "string" ? data : (data as BlobPart)], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export const assetUrl = (key: string) =>
  `/api/assets/${key.split("/").map(encodeURIComponent).join("/")}`;
export function slug(scene: Pick<Scene, "title">) {
  return scene.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "scene";
}

/** False around a panel that is kept, with what is typed in it, but out of sight: then it has nothing to show in the viewport. */
export const LensShown = createContext(true);
/** Set a viewport overlay while mounted (and whenever deps change). */
export function useOverlay(id: string, make: Parameters<typeof viewportBridge.setOverlay>[1], deps: unknown[]) {
  const shown = useContext(LensShown);
  useEffect(() => {
    if (!shown) return;
    viewportBridge.setOverlay(id, make);
    return () => viewportBridge.setOverlay(id, null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, shown]);
}
export function useView(view: ViewOverride | null) {
  const shown = useContext(LensShown), key = JSON.stringify(view);
  useEffect(() => {
    if (!shown) return;
    viewportBridge.setView(view);
    return () => viewportBridge.setView(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, shown]);
}
export function useSun(sun: SunLight | null) {
  const shown = useContext(LensShown), key = JSON.stringify(sun);
  useEffect(() => {
    if (!shown) return;
    viewportBridge.setSun(sun);
    return () => viewportBridge.setSun(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, shown]);
}

function toPlan(svg: SVGSVGElement, clientX: number, clientY: number): Vec2 | null {
  const pt = svg.createSVGPoint();
  pt.x = clientX;
  pt.y = clientY;
  const m = svg.getScreenCTM();
  if (!m) return null;
  const p = pt.matrixTransform(m.inverse());
  return { x: p.x, z: p.y };
}
/** A plan view in scene metres: x right, z down the page (so -Z is up). */
export function PlanSvg({
  scene,
  children,
  label,
  padding = 1,
  onClick,
  className,
  fit = "bounds",
  onPointer,
  role = "img",
}: {
  /** "group" when the plan holds focusable controls (an img hides its children). */
  role?: "img" | "group";
  /** Pointer down, move and up in plan metres, for dragging on the plan. */
  onPointer?: (type: "down" | "move" | "up", p: Vec2) => void;
  fit?: "bounds" | "objects";
  scene: Scene;
  children?: ReactNode;
  label: string;
  padding?: number;
  onClick?: (p: Vec2) => void;
  className?: string;
}) {
  const { width, depth } = scene.bounds;
  const fitObjects = fit === "objects" && scene.objects.length > 0;
  const box = scene.objects.reduce(
    (b, o) => {
      for (const p of footprint(o)) {
        b.x0 = Math.min(b.x0, p.x);
        b.x1 = Math.max(b.x1, p.x);
        b.z0 = Math.min(b.z0, p.z);
        b.z1 = Math.max(b.z1, p.z);
      }
      return b;
    },
    fitObjects
      ? { x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity }
      : { x0: -width / 2, x1: width / 2, z0: -depth / 2, z1: depth / 2 },
  );
  const vb = [box.x0 - padding, box.z0 - padding, box.x1 - box.x0 + 2 * padding, box.z1 - box.z0 + 2 * padding];
  return (
    <svg
      role={role}
      aria-label={label}
      viewBox={vb.join(" ")}
      className={`${className ?? "w-full h-56 bg-muted/30 rounded-sm"}${onPointer ? " select-none touch-none" : ""}`}
      onClick={
        onClick &&
        ((e) => {
          const p = toPlan(e.currentTarget, e.clientX, e.clientY);
          if (p) onClick(p);
        })
      }
      onPointerDown={
        onPointer &&
        ((e) => {
          const p = toPlan(e.currentTarget, e.clientX, e.clientY);
          if (!p) return;
          // Dragging on the plan must not select its labels.
          e.preventDefault();
          e.currentTarget.setPointerCapture?.(e.pointerId);
          onPointer("down", p);
        })
      }
      onPointerMove={
        onPointer &&
        ((e) => {
          const p = toPlan(e.currentTarget, e.clientX, e.clientY);
          if (p) onPointer("move", p);
        })
      }
      onPointerUp={
        onPointer &&
        ((e) => {
          const p = toPlan(e.currentTarget, e.clientX, e.clientY);
          if (p) onPointer("up", p);
        })
      }
    >
      <rect x={-width / 2} y={-depth / 2} width={width} height={depth} fill="none" stroke="currentColor" strokeOpacity={0.3} strokeWidth={0.03} strokeDasharray="0.2 0.1" />
      {children}
    </svg>
  );
}
export const pts = (list: Vec2[]) => list.map((p) => `${p.x},${p.z}`).join(" ");
export function Footprints({
  objects,
  selected = [],
  onSelect,
  highlight,
}: {
  objects: SceneObject[];
  selected?: string[];
  onSelect?: (id: string, extend: boolean) => void;
  highlight?: Set<string>;
}) {
  return (
    <g>
      {objects
        .filter((o) => o.visible && o.kind !== "camera" && o.kind !== "fixture")
        .map((o) => (
          <polygon
            key={o.id}
            points={pts(footprint(o))}
            fill={highlight?.has(o.id) ? "#f0806a33" : "currentColor"}
            fillOpacity={highlight?.has(o.id) ? 1 : 0.08}
            stroke={highlight?.has(o.id) ? "#f0806a" : "currentColor"}
            style={selected.includes(o.id) ? selectedStroke : undefined}
            strokeOpacity={selected.includes(o.id) || highlight?.has(o.id) ? 1 : 0.4}
            strokeWidth={0.04}
            onClick={onSelect && ((e) => (e.stopPropagation(), onSelect(o.id, e.shiftKey)))}
          >
            <title>{o.name}</title>
          </polygon>
        ))}
    </g>
  );
}
export function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="space-y-2 py-2" aria-label={title}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[11px] uppercase tracking-wider text-foreground">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}
export function NumberField({
  label,
  value,
  onCommit,
  disabled,
  step = 0.1,
  min,
  max,
  quantity,
}: {
  label: string;
  value: number;
  onCommit: (v: number) => void;
  disabled?: boolean;
  step?: number;
  min?: number;
  max?: number;
  quantity?: 'length';
}) {
  const units = useDisplayUnits();
  const length = quantity === 'length';
  const displayLabel = length ? `${label.replace(/\s*\(m\)$/, '')} (${units === 'imperial' ? 'ft & in' : 'm'})` : label;
  return (
    <label className="block text-xs">
      {displayLabel}
      {length ? <LengthInput aria-label={displayLabel} value={value} min={min} max={max} disabled={disabled} onCommit={onCommit} /> : <input
        key={value}
        type="number"
        aria-label={label}
        className="mt-1 w-full rounded-sm border bg-background px-2 py-1"
        defaultValue={value}
        step={step}
        min={min}
        max={max}
        disabled={disabled}
        onBlur={(e) => {
          const v = Number(e.target.value);
          if (e.target.value.trim() && Number.isFinite(v) && v !== value && (min === undefined || v >= min) && (max === undefined || v <= max)) onCommit(v);
          // A refused value must not stay on screen as if the scene held it.
          else e.target.value = String(value);
        }}
      />}
    </label>
  );
}
